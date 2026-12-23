import type { CompletionUsage } from "openai/resources/completions";
import type { ChatCompletionChunk, ChatCompletionCreateParamsStreaming } from "openai/resources/chat/completions";
import { LlmBudgetExhaustedError } from "../../../core/errors";
import type {
  Clock,
  LlmClient,
  LlmFailedUsage,
  LlmProgress,
  LlmRequest,
  LlmResult,
  LlmUsage,
  Logger,
} from "../../../core/ports";
import type { PermitSource } from "../../../core/priority-limiter";
import { withRetry } from "../../../core/retry";
import type { LlmConfig } from "../../config";
import { isCapacityFailure, withCapacityRetry } from "./capacity-retry";
import { buildParams, fetchModelCard, type DesiredParams, type ModelCard } from "./capabilities";
import { classifyLlmError, reportAccountExhausted, toLlmError } from "./errors";
import { sharedDailyQuotaWatch, type DailyQuotaWatch } from "./quota";
import { escapeThinkTags } from "./sanitize";
import { createEvrenSdk } from "./sdk";

export interface EvrenClientDeps {
  config: LlmConfig;
  logger: Logger;
  clock: Clock;
  fetch?: typeof fetch;
  random?: () => number;

  desired?: DesiredParams;
  maxAttempts?: number;
  streamIdleTimeoutMs?: number;
  capacityBudgetMs?: number;
  quotaWatch?: DailyQuotaWatch;
  permits?: PermitSource;
}

interface EvrenBody extends ChatCompletionCreateParamsStreaming {
  thinking?: boolean;
}

const MIN_MAX_TOKENS = 4096;
const MAX_ATTEMPTS = 4;

function reasoningLength(delta: unknown): number {
  if (typeof delta !== "object" || delta === null) return 0;
  const d = delta as Record<string, unknown>;
  const r =
    typeof d.reasoning === "string" ? d.reasoning : typeof d.reasoning_content === "string" ? d.reasoning_content : "";
  return r.length;
}

function mapFinish(reason: string | null | undefined): LlmResult["finishReason"] {
  return reason === "stop" ? "stop" : reason === "length" ? "length" : "other";
}

function count(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined;
}

function toUsageDetail(u: CompletionUsage): LlmUsage {
  const completion = count(u.completion_tokens) ?? 0;
  const thought = count(u.completion_tokens_details?.reasoning_tokens);
  const cached = count(u.prompt_tokens_details?.cached_tokens);
  return {
    inputTokens: count(u.prompt_tokens) ?? 0,
    outputTokens: thought !== undefined ? Math.max(completion - thought, 0) : completion,
    ...(cached !== undefined ? { cachedInputTokens: cached } : {}),
    ...(thought !== undefined ? { thoughtTokens: thought } : {}),
  };
}

function chargedCr(u: unknown): number | undefined {
  if (typeof u !== "object" || u === null) return undefined;
  const e = (u as Record<string, unknown>).evren;
  if (typeof e !== "object" || e === null) return undefined;
  const v = (e as Record<string, unknown>).credits_charged_cr;
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : undefined;
}

function numberHeader(h: Headers, name: string): number | undefined {
  const v = h.get(name);
  if (v === null || v.trim() === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

export function createEvrenClient(deps: EvrenClientDeps): LlmClient {
  const { config, logger, clock } = deps;
  const quotaWatch = deps.quotaWatch ?? sharedDailyQuotaWatch(clock);
  const sdk = createEvrenSdk({ ...config, streamIdleTimeoutMs: deps.streamIdleTimeoutMs }, deps.fetch);
  let cardPromise: Promise<ModelCard | undefined> | undefined;
  const getCard = (): Promise<ModelCard | undefined> => {
    cardPromise ??= fetchModelCard((p) => sdk.get<unknown>(p), config.model).then((card) => {
      if (!card) {
        cardPromise = undefined;
        logger.warn("evren.model_card_unavailable", { model: config.model });
      }
      return card;
    });
    return cardPromise;
  };

  async function attempt(
    req: LlmRequest,
    signal: AbortSignal | undefined,
    onProgress?: (p: LlmProgress) => void,
    onFailedUsage?: (u: LlmFailedUsage) => void,
  ) {
    const card = await getCard();
    const messages = req.messages.map((m) => ({ role: m.role, content: escapeThinkTags(m.content) }));
    const promptEstimate = Math.ceil(messages.reduce((n, m) => n + m.content.length, 0) / 3);
    let maxTokens = Math.max(req.maxTokens ?? config.maxTokens, MIN_MAX_TOKENS);
    if (card?.contextLength !== undefined) {
      maxTokens = Math.min(maxTokens, Math.max(card.contextLength - promptEstimate, MIN_MAX_TOKENS));
    }
    if (card?.maxOutputTokens !== undefined) maxTokens = Math.min(maxTokens, card.maxOutputTokens);
    const body: EvrenBody = {
      model: config.model,
      messages,
      stream: true,
      max_tokens: maxTokens,
      ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
      ...buildParams(card, {
        thinking: config.thinking,
        reasoningEffort: config.reasoningEffort,
        streamUsage: true,
        ...deps.desired,
      }),
    };

    const started = clock.now();
    logger.info("evren.request.start", {
      model: config.model,
      promptChars: messages.reduce((n, m) => n + m.content.length, 0),
      maxTokens,
      thinking: config.thinking,
    });
    const { data: stream, response } = await sdk.chat.completions.create(body, { signal }).withResponse();
    const requestId = response.headers.get("x-request-id") ?? undefined;
    const dailyRemainingTokens = numberHeader(response.headers, "x-evren-daily-remaining-tokens");
    quotaWatch.observe(dailyRemainingTokens, clock.now(), logger);

    let content = "";
    let reasoningChars = 0;
    let finish: string | null | undefined;
    let firstChunk = true;
    let usage: LlmResult["usage"];
    let usageDetail: LlmUsage | undefined;
    let costCr: number | undefined;
    try {
      for await (const chunk of stream as AsyncIterable<ChatCompletionChunk>) {
        if (firstChunk) {
          firstChunk = false;
          logger.info("evren.first_chunk", { latencyMs: clock.now() - started });
        }
        const choice = chunk.choices[0];
        if (choice) {
          const delta = choice.delta;
          if (typeof delta?.content === "string") content += delta.content;
          reasoningChars += reasoningLength(delta);
          if (choice.finish_reason) finish = choice.finish_reason;
          onProgress?.({ contentChars: content.length, reasoningChars });
        }
        if (chunk.usage) {
          usage = { promptTokens: chunk.usage.prompt_tokens, completionTokens: chunk.usage.completion_tokens };
          usageDetail = toUsageDetail(chunk.usage);
          costCr = chargedCr(chunk.usage);
        }
      }

      const finishReason = mapFinish(finish);
      logger.info("evren.response", {
        model: config.model,
        requestId,
        dailyRemaining: dailyRemainingTokens,
        durationMs: clock.now() - started,
        finishReason,
        inputTok: usage?.promptTokens,
        outputTok: usage?.completionTokens,
        contentChars: content.length,
        reasoningChars,
      });
      if (finishReason === "length" && content.trim() === "") {
        throw new LlmBudgetExhaustedError(
          `The model used its whole ${maxTokens}-token budget thinking and produced no answer. Raise EVREN_MAX_TOKENS or use a model/setting with less reasoning.`,
          { code: "max_tokens_exhausted" },
        );
      }
      return {
        content,
        finishReason,
        usage,
        usageDetail,
        ...(costCr !== undefined ? { costCr } : {}),
        requestId,
        dailyRemainingTokens,
      } satisfies LlmResult;
    } catch (err) {
      if (usageDetail !== undefined || costCr !== undefined) {
        onFailedUsage?.({ usage: usageDetail, ...(costCr !== undefined ? { costCr } : {}) });
      }
      throw err;
    }
  }

  return {
    async complete(req, opts) {
      const signal = opts?.signal;
      return withRetry(
        async () => {
          try {
            return await withCapacityRetry(() => attempt(req, signal, opts?.onProgress, opts?.onFailedUsage), {
              endpoint: "chat",
              logger,
              clock,
              random: deps.random,
              signal,
              maxTotalWaitMs: deps.capacityBudgetMs,
              permits: deps.permits,
              onPermitWait: opts?.onPermitWait,
              onStart: opts?.onStart,
            });
          } catch (err) {
            if (signal?.aborted) throw err;
            const e = toLlmError(err, clock.now());
            logger.warn("evren.error", { code: e.code, retryable: e.retryable, message: e.message });
            reportAccountExhausted(e, logger, { endpoint: "chat", model: config.model });
            throw e;
          }
        },
        {
          classify: (e) => (isCapacityFailure(e) ? { retry: false } : classifyLlmError(e, clock.now())),
          maxAttempts: deps.maxAttempts ?? MAX_ATTEMPTS,
          baseMs: 1000,
          capMs: 30_000,
          clock,
          signal,
          random: deps.random,
          onRetry: ({ attempt: n, delayMs }) => logger.warn("evren.retry", { attempt: n, delayMs }),
        },
      );
    },
  };
}
