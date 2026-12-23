import { GoogleGenAI, ThinkingLevel } from "@google/genai";
import {
  AppError,
  LlmBudgetExhaustedError,
  LlmRequestError,
  LlmSafetyBlockedError,
  LlmEmptyResponseError,
  LlmUnavailableError,
} from "../../../core/errors";
import type {
  ChatMessage,
  Clock,
  LlmClient,
  LlmProgress,
  LlmRequest,
  LlmResult,
  LlmUsage,
  Logger,
} from "../../../core/ports";
import { withRetry } from "../../../core/retry";
import { failureInfoOf } from "../../llm/failure-info";
import { registerSecret } from "../../redact";
import { geminiStatusOf, toGeminiError } from "./errors";

export interface GeminiUsageMetadata {
  promptTokenCount?: number;
  candidatesTokenCount?: number;
  cachedContentTokenCount?: number;
  thoughtsTokenCount?: number;
}

export interface GeminiChunk {
  text?: string;
  usageMetadata?: GeminiUsageMetadata;
  promptFeedback?: { blockReason?: string };
  candidates?: Array<{ finishReason?: string; content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>;
}

export type GeminiThinkingConfig = ({ thinkingBudget: number } | { thinkingLevel: ThinkingLevel }) & {
  includeThoughts?: boolean;
};

export interface GeminiStreamParams {
  model: string;
  contents: Array<{ role: "user" | "model"; parts: Array<{ text: string }> }>;
  config: {
    systemInstruction?: string;
    temperature?: number;
    maxOutputTokens: number;
    abortSignal: AbortSignal;
    thinkingConfig?: GeminiThinkingConfig;
  };
}

export interface GeminiSdkLike {
  generateContentStream(params: GeminiStreamParams): Promise<AsyncIterable<GeminiChunk>>;
}

export interface GeminiTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface GeminiClientOptions {
  apiKey: string;
  model: string;

  timeoutMs: number;

  stallTimeoutMs?: number;
  maxOutputTokens: number;
  logger: Logger;
  clock: Clock;

  maxAttempts?: number;
  sdkFactory?: (apiKey: string) => GeminiSdkLike;

  thinkingLevel?: GeminiThinkingLevelName;
  timers?: GeminiTimers;
}

const SAFETY_FINISH = new Set(["SAFETY", "RECITATION", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII"]);
const MAX_HONORED_RETRY_MS = 60_000;
const DEFAULT_STALL_TIMEOUT_MS = 60_000;

const defaultTimers: GeminiTimers = {
  setTimeout: (fn, ms) => {
    const h = setTimeout(fn, ms);
    h.unref();
    return h;
  },
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

export function realGeminiSdk(apiKey: string): GeminiSdkLike {
  const ai = new GoogleGenAI({ apiKey });
  return { generateContentStream: (params) => ai.models.generateContentStream(params) };
}

export type GeminiThinkingLevelName = "minimal" | "low" | "medium" | "high";

const THINKING_LEVELS: Record<GeminiThinkingLevelName, ThinkingLevel> = {
  minimal: ThinkingLevel.MINIMAL,
  low: ThinkingLevel.LOW,
  medium: ThinkingLevel.MEDIUM,
  high: ThinkingLevel.HIGH,
};

export const NO_MINIMAL_THINKING_MODELS: readonly RegExp[] = [
  /^gemini-3\.8-flash(?!-lite)/,
  /^gemini-3\.6-flash(?!-lite)/,
  /^gemini-3\.1-flash-lite/,
];

export function thinkingConfigFor(model: string, override?: GeminiThinkingLevelName): GeminiThinkingConfig | undefined {
  if (model.startsWith("gemini-2.5")) return { thinkingBudget: 0 };
  const m = /^gemini-(\d+)/.exec(model);
  if (!m || Number(m[1]) < 3) return undefined;
  if (override) return { thinkingLevel: THINKING_LEVELS[override], includeThoughts: true };
  const noMinimal = NO_MINIMAL_THINKING_MODELS.some((re) => re.test(model));
  return { thinkingLevel: noMinimal ? ThinkingLevel.LOW : ThinkingLevel.MINIMAL, includeThoughts: true };
}

export function toGeminiContents(messages: ChatMessage[]): {
  systemInstruction?: string;
  contents: GeminiStreamParams["contents"];
} {
  const system = messages.filter((m) => m.role === "system").map((m) => m.content);
  const contents = messages
    .filter((m) => m.role !== "system")
    .map((m) => ({
      role: m.role === "assistant" ? ("model" as const) : ("user" as const),
      parts: [{ text: m.content }],
    }));
  return { systemInstruction: system.length > 0 ? system.join("\n\n") : undefined, contents };
}

function thoughtLength(chunk: GeminiChunk): number {
  let n = 0;
  for (const part of chunk.candidates?.[0]?.content?.parts ?? []) {
    if (part.thought === true && typeof part.text === "string") n += part.text.length;
  }
  return n;
}

function contentText(chunk: GeminiChunk): string {
  const parts = chunk.candidates?.[0]?.content?.parts;
  if (!parts) return chunk.text ?? "";
  let out = "";
  for (const part of parts) if (part.thought !== true && typeof part.text === "string") out += part.text;
  return out;
}

function timeoutError(kind: "total" | "stall"): LlmUnavailableError {
  return new LlmUnavailableError(kind === "stall" ? "The Gemini stream stalled." : "The Gemini request timed out.");
}

export function createGeminiClient(opts: GeminiClientOptions): LlmClient {
  const sdk = (opts.sdkFactory ?? realGeminiSdk)(opts.apiKey);
  const maxAttempts = opts.maxAttempts ?? 2;
  const { logger, clock, model } = opts;
  const timers = opts.timers ?? defaultTimers;
  const stallMs = opts.stallTimeoutMs ?? DEFAULT_STALL_TIMEOUT_MS;

  async function attempt(
    req: LlmRequest,
    callerSignal: AbortSignal | undefined,
    onProgress: ((p: LlmProgress) => void) | undefined,
    last: { status: number },
  ): Promise<LlmResult> {
    const started = clock.now();
    const ctrl = new AbortController();
    let timedOut: "total" | "stall" | undefined;
    const expire = (kind: "total" | "stall") => () => {
      timedOut ??= kind;
      ctrl.abort();
    };
    const timer = timers.setTimeout(expire("total"), opts.timeoutMs);
    let stallTimer: unknown;

    const armStall = (): void => {
      if (stallMs <= 0) return;
      if (stallTimer !== undefined) timers.clearTimeout(stallTimer);
      stallTimer = timers.setTimeout(expire("stall"), stallMs);
    };
    armStall();
    const onCaller = () => ctrl.abort();
    if (callerSignal?.aborted) ctrl.abort();
    else callerSignal?.addEventListener("abort", onCaller, { once: true });

    try {
      const { systemInstruction, contents } = toGeminiContents(req.messages);
      if (contents.length === 0) throw new LlmRequestError("The Gemini request has no user content.");
      const stream = await sdk.generateContentStream({
        model,
        contents,
        config: {
          systemInstruction,
          temperature: req.temperature,
          maxOutputTokens: req.maxTokens ?? opts.maxOutputTokens,
          abortSignal: ctrl.signal,
          thinkingConfig: thinkingConfigFor(model, opts.thinkingLevel),
        },
      });
      let content = "";
      let reasoningChars = 0;
      let usage: GeminiUsageMetadata | undefined;
      let finish: string | undefined;
      let blocked = false;
      armStall();
      for await (const chunk of stream) {
        if (ctrl.signal.aborted) break;
        armStall();
        if (chunk.promptFeedback?.blockReason) blocked = true;
        const fr = chunk.candidates?.[0]?.finishReason;
        if (fr) finish = fr;
        if (chunk.usageMetadata && Object.keys(chunk.usageMetadata).length > 0) usage = chunk.usageMetadata;
        const thoughtLen = thoughtLength(chunk);
        if (thoughtLen > 0) {
          reasoningChars += thoughtLen;
          onProgress?.({ contentChars: content.length, reasoningChars });
        }
        const text = contentText(chunk);
        if (text) {
          content += text;
          onProgress?.({ contentChars: content.length, reasoningChars });
        }
      }
      if (callerSignal?.aborted) throw callerSignal.reason;
      if (timedOut) throw timeoutError(timedOut);
      if (blocked || (finish !== undefined && SAFETY_FINISH.has(finish))) throw new LlmSafetyBlockedError();
      if (content === "" && finish === "MAX_TOKENS") {
        throw new LlmBudgetExhaustedError("Gemini hit the output token limit before producing any text.");
      }
      if (content === "" && finish !== "MAX_TOKENS") throw new LlmEmptyResponseError("The Gemini response was empty.");

      const result: LlmResult = {
        content,
        finishReason: finish === "STOP" ? "stop" : finish === "MAX_TOKENS" ? "length" : "other",
        provider: "gemini",
        model,
      };
      if (usage) {
        const detail: LlmUsage = {
          inputTokens: usage.promptTokenCount ?? 0,
          outputTokens: usage.candidatesTokenCount ?? 0,
        };
        if (usage.cachedContentTokenCount !== undefined) detail.cachedInputTokens = usage.cachedContentTokenCount;
        if (usage.thoughtsTokenCount !== undefined) detail.thoughtTokens = usage.thoughtsTokenCount;
        result.usageDetail = detail;

        result.usage = {
          promptTokens: detail.inputTokens,
          completionTokens: detail.outputTokens + (detail.thoughtTokens ?? 0),
        };
      }
      logger.info("gemini.response", {
        model,
        inputTok: result.usageDetail?.inputTokens ?? 0,
        outputTok: result.usageDetail?.outputTokens ?? 0,
        cachedTok: result.usageDetail?.cachedInputTokens ?? 0,
        thoughtTok: result.usageDetail?.thoughtTokens ?? 0,
        ms: clock.now() - started,
      });
      return result;
    } catch (e) {
      if (callerSignal?.aborted) throw callerSignal.reason;
      const mapped = timedOut ? timeoutError(timedOut) : toGeminiError(e, clock.now());
      last.status = timedOut ? 0 : geminiStatusOf(e);
      logger.error("gemini.error", {
        model,
        status: last.status,
        code: mapped.code,
        providerStatus: failureInfoOf(mapped)?.providerStatus,
      });
      throw mapped;
    } finally {
      timers.clearTimeout(timer);
      if (stallTimer !== undefined) timers.clearTimeout(stallTimer);
      callerSignal?.removeEventListener("abort", onCaller);
    }
  }

  return {
    async complete(req, o = {}) {
      const unregister = registerSecret(opts.apiKey);
      const last = { status: 0 };
      try {
        return await withRetry((_n) => attempt(req, o.signal, o.onProgress, last), {
          maxAttempts,
          baseMs: 500,
          capMs: 4000,
          clock,
          signal: o.signal,
          onRetry: ({ attempt: n, delayMs, error }) => {
            logger.warn("gemini.retry", {
              model,
              attempt: n,
              delayMs: Math.round(delayMs),
              status: last.status,
              code: error instanceof AppError ? error.code : undefined,
            });
          },
          classify: (err) => {
            if (!(err instanceof AppError) || !err.retryable) return { retry: false };
            const afterMs = err.retryAfterMs;
            if (afterMs !== undefined && afterMs > MAX_HONORED_RETRY_MS) return { retry: false };
            return { retry: true, afterMs };
          },
        });
      } finally {
        unregister();
      }
    },
  };
}
