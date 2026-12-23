import {
  AppError,
  LlmAuthError,
  LlmCapacityExhaustedError,
  LlmEmptyResponseError,
  LlmSafetyBlockedError,
  LlmSlowError,
  LlmUnavailableError,
  ProviderUnavailableError,
} from "../../core/errors";
import type {
  Clock,
  CostRecorder,
  LlmAttempt,
  LlmClient,
  LlmFailedUsage,
  LlmProgress,
  LlmProviderId,
  LlmRequest,
  LlmResult,
  Logger,
} from "../../core/ports";
import type { ProviderTimeouts, RouterConfig } from "../config";
import { redact } from "../redact";
import { CircuitBreaker, llmCircuitBreaker } from "./circuit-breaker";
import { failureInfoOf } from "./failure-info";

export interface RouterProvider {
  id: LlmProviderId;
  model: string;
  client: LlmClient;
}

export interface RouterTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

export interface LlmRouterOptions {
  providers: RouterProvider[];
  config: RouterConfig;
  clock: Clock;
  cost?: CostRecorder;
  logger: Logger;

  timers?: RouterTimers;

  breaker?: CircuitBreaker;
}

type AbortReason = "first_token_timeout" | "content_start_timeout" | "slow" | "stall" | "budget";
type CompleteOpts = { signal?: AbortSignal; onProgress?: (p: LlmProgress) => void };
interface AttemptState {
  reason?: AbortReason;
  reported: boolean;
  streamed: boolean;
}
type AttemptReason = NonNullable<LlmAttempt["reason"]>;

interface Failure {
  provider: RouterProvider;
  error: unknown;
  reason: AttemptReason;
}

const defaultTimers: RouterTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>),
};

const CHECK_INTERVAL_MS = 1000;

const RATE_WINDOW_MS = 10_000;

const MIN_RATE_SPAN_MS = 1000;

function isTerminal(e: unknown): boolean {
  return e instanceof LlmSafetyBlockedError;
}

function attemptReason(e: unknown, aborted: AbortReason | undefined): AttemptReason {
  if (aborted) return aborted;
  if (e instanceof LlmSafetyBlockedError) return "safety";
  if (e instanceof LlmAuthError) return "auth";
  return "error";
}

function codeOf(e: unknown): string | undefined {
  return e instanceof AppError ? e.code : undefined;
}

const MESSAGE_CAP = 300;
const RAW_CAP = 20_000;
const SCRUB_SOURCE_CAP = 20_000;
const SCRUB_SOURCES_MAX = 16;
const SCRUB_WINDOW = 16;
const SHORT_MIN = 2;

function unescapeJson(text: string): string {
  return text.replace(/\\(n|r|t|"|\\)/g, (_m, c: string) =>
    c === "n" ? "\n" : c === "r" ? "\r" : c === "t" ? "\t" : c,
  );
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function scrubPrompt(text: string, req: LlmRequest): string {
  const all = req.messages
    .slice(0, SCRUB_SOURCES_MAX)
    .map((m) => m.content.slice(0, SCRUB_SOURCE_CAP))
    .filter((c) => c.trim().length > 0);
  const long = all.filter((c) => c.length >= SCRUB_WINDOW);
  const short = [...new Set(all.filter((c) => c.length < SCRUB_WINDOW).map((c) => c.trim()))].filter(
    (c) => c.length >= SHORT_MIN,
  );
  let out = text;
  for (const s of short) {
    out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(s)}(?![\\p{L}\\p{N}])`, "gu"), "[prompt]");
  }
  if (long.length === 0) return out;
  const grams = new Set<string>();
  for (const s of long) for (let i = 0; i + SCRUB_WINDOW <= s.length; i++) grams.add(s.slice(i, i + SCRUB_WINDOW));
  const masked = new Array<boolean>(out.length).fill(false);
  for (let i = 0; i + SCRUB_WINDOW <= out.length; i++) {
    if (grams.has(out.slice(i, i + SCRUB_WINDOW))) for (let j = i; j < i + SCRUB_WINDOW; j++) masked[j] = true;
  }
  let result = "";
  let inMask = false;
  for (let i = 0; i < out.length; i++) {
    if (masked[i]) {
      if (!inMask) result += "[prompt]";
      inMask = true;
    } else {
      inMask = false;
      result += out[i];
    }
  }
  return result;
}

function numericField(e: unknown, name: string): number | undefined {
  if (typeof e !== "object" || e === null) return undefined;
  const v = (e as Record<string, unknown>)[name];
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function failureDetails(e: unknown, req: LlmRequest): Partial<LlmAttempt> {
  const info = failureInfoOf(e);
  const raw = info?.detail ?? (e instanceof Error ? e.message : "");
  const httpStatus = info?.httpStatus ?? numericField(e, "status");
  const clientError = httpStatus !== undefined && httpStatus >= 400 && httpStatus < 500;
  const message = clientError
    ? ""
    : scrubPrompt(unescapeJson(redact(raw.slice(0, RAW_CAP))), req).slice(0, MESSAGE_CAP);
  const retryAfterMs = info?.retryAfterMs ?? (e instanceof AppError ? e.retryAfterMs : undefined);
  return {
    ...(httpStatus !== undefined ? { httpStatus } : {}),
    ...(info?.providerStatus !== undefined ? { providerStatus: redact(info.providerStatus).slice(0, 64) } : {}),
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    ...(message !== "" ? { message } : {}),
  };
}

function isSymptom(f: Failure): boolean {
  return f.error instanceof LlmSlowError || f.reason === "stall";
}

export class LlmRouter implements LlmClient {
  private readonly timers: RouterTimers;
  private readonly breaker: CircuitBreaker;
  private sticky?: RouterProvider;
  private budgetStartedAt?: number;

  constructor(private readonly o: LlmRouterOptions) {
    this.timers = o.timers ?? defaultTimers;
    this.breaker = o.breaker ?? llmCircuitBreaker;
  }

  async complete(req: LlmRequest, opts: CompleteOpts = {}): Promise<LlmResult> {
    const { providers, cost, logger, clock, config } = this.o;
    const order = this.sticky ? [this.sticky, ...providers.filter((p) => p !== this.sticky)] : [...providers];
    const candidates = order;
    const failures: Failure[] = [];
    let attempted = 0;
    let evrenAccountExhausted = false;
    this.budgetStartedAt ??= clock.now();

    for (let i = 0; i < candidates.length; i++) {
      const p = candidates[i]!;
      if (opts.signal?.aborted) throw opts.signal.reason;
      if (evrenAccountExhausted && p.id === "evren") continue;
      if (this.budgetLeftMs() === 0) throw this.budgetExhausted(failures);
      const hasNext = i < candidates.length - 1;
      const key = CircuitBreaker.key(p.id, p.model);
      if (hasNext && config.breakerCooldownMs > 0 && this.breaker.isOpen(key, clock.now())) {
        cost?.recordAttempt({ provider: p.id, model: p.model, ok: false, reason: "circuit_open", ms: 0 });
        logger.info("router.attempt", { provider: p.id, model: p.model, ok: false, reason: "circuit_open", ms: 0 });
        continue;
      }
      if (attempted > 0) opts.onProgress?.({ contentChars: 0, reasoningChars: 0 });
      attempted++;
      const started = clock.now();
      const abortRef: AttemptState = { reported: false, streamed: false };
      try {
        const result = await this.attempt(p, req, opts, abortRef, hasNext);
        const ms = clock.now() - started;
        this.breaker.recordSuccess(key);
        cost?.recordAttempt({ provider: p.id, model: p.model, ok: true, ms });
        logger.info("router.attempt", { provider: p.id, model: p.model, ok: true, ms });
        cost?.recordLlm({
          provider: p.id,
          model: p.model,
          usage: result.usageDetail,
          ...(result.costCr !== undefined ? { costCr: result.costCr } : {}),
        });
        if (p !== providers[0]) {
          cost?.markFallback();
          logger.info("router.fallback", { provider: p.id, model: p.model });
        }
        this.sticky = p;
        return { ...result, provider: p.id, model: p.model };
      } catch (e) {
        const ms = clock.now() - started;
        if (opts.signal?.aborted) throw opts.signal.reason;
        const reason = attemptReason(e, abortRef.reason);
        const errorCode = codeOf(e);
        const details = failureDetails(e, req);
        if (p.id === "evren" && !abortRef.reported && (abortRef.streamed || abortRef.reason)) {
          logger.warn("llm.attempt_cost_unknown", {
            provider: p.id,
            model: p.model,
            reason,
            errorCode,
            elapsedMs: ms,
          });
        }
        cost?.recordAttempt({ provider: p.id, model: p.model, ok: false, reason, errorCode, ...details, ms });
        logger.warn("router.attempt", { provider: p.id, model: p.model, ok: false, reason, errorCode, ms });
        logger.warn("llm.attempt_failed", {
          provider: p.id,
          model: p.model,
          errorCode,
          reason,
          ...details,
          elapsedMs: ms,
        });

        if (
          e instanceof LlmUnavailableError &&
          !(e instanceof LlmEmptyResponseError) &&
          this.breaker.recordFailure(key, clock.now(), config.breakerCooldownMs)
        ) {
          logger.warn("router.circuit_open", {
            provider: p.id,
            model: p.model,
            cooldownMs: config.breakerCooldownMs,
          });
        }
        if (abortRef.reason === "budget") throw e;
        if (!abortRef.reason && isTerminal(e)) throw e;
        if (p.id === "evren" && e instanceof LlmCapacityExhaustedError) {
          evrenAccountExhausted = true;
          if (!candidates.slice(i + 1).some((c) => c.id !== "evren")) throw e;
          logger.warn("router.evren_account_exhausted", { model: p.model, code: e.providerCode });
        }
        failures.push({ provider: p, error: e, reason });
      }
    }

    throw this.exhausted(failures, candidates.length);
  }

  private budgetLeftMs(): number | undefined {
    const total = this.o.config.jobBudgetMs;
    if (!(total > 0) || this.budgetStartedAt === undefined) return undefined;
    return Math.max(0, total - (this.o.clock.now() - this.budgetStartedAt));
  }

  private budgetExhausted(failures: Failure[]): ProviderUnavailableError {
    this.o.logger.warn("router.budget_exhausted", {
      budgetMs: this.o.config.jobBudgetMs,
      attempts: failures.map((f) => `${f.provider.id}:${f.reason}`).join(","),
    });
    return new ProviderUnavailableError("The time budget for this job's model calls was exhausted.", {
      stage: "llm",
      cause: failures[failures.length - 1]?.error,
    });
  }

  private exhausted(failures: Failure[], candidateCount: number): unknown {
    const last = failures[failures.length - 1];
    if (!last) return new ProviderUnavailableError();
    this.o.logger.warn("router.exhausted", {
      attempts: failures.map((f) => `${f.provider.id}:${f.reason}:${codeOf(f.error) ?? "unknown"}`).join(","),
    });
    const causes = failures.filter((f) => !isSymptom(f));
    const pool = causes.length > 0 ? causes : failures;
    const picked = pool[pool.length - 1]!;
    if (candidateCount > 1 && pool.every((f) => f.error instanceof LlmUnavailableError)) {
      return new ProviderUnavailableError(undefined, { cause: picked.error });
    }
    return picked.error;
  }

  private attempt(
    p: RouterProvider,
    req: LlmRequest,
    opts: CompleteOpts,
    abortRef: AttemptState,
    hasNext: boolean,
  ): Promise<LlmResult> {
    const { clock, cost } = this.o;
    const config: ProviderTimeouts = p.id === "evren" ? this.o.config.evren : this.o.config;
    const budgetLeft = this.budgetLeftMs();
    const t = this.timers;
    const ctl = new AbortController();
    let chars = 0;
    const startedAt = clock.now();
    let lastProgressAt = startedAt;
    let startRef = startedAt;
    let waitingForPermit = false;

    let firstAt: number | undefined;
    let contentAt: number | undefined;
    let contentChars = 0;

    let samples: Array<{ t: number; c: number }> = [];
    let firstTimer: unknown;
    let budgetTimer: unknown;
    let interval: unknown;
    let onCallerAbort: (() => void) | undefined;

    const cleanup = (): void => {
      if (firstTimer !== undefined) t.clearTimeout(firstTimer);
      if (budgetTimer !== undefined) t.clearTimeout(budgetTimer);
      if (interval !== undefined) t.clearInterval(interval);
      if (onCallerAbort) opts.signal?.removeEventListener("abort", onCallerAbort);
    };

    return new Promise<LlmResult>((resolve, reject) => {
      const fail = (reason: AbortReason): void => {
        if (abortRef.reason || ctl.signal.aborted) return;
        abortRef.reason = reason;
        const err =
          reason === "budget"
            ? new ProviderUnavailableError("The time budget for this job's model calls was exhausted.", {
                stage: "llm",
              })
            : reason === "stall"
              ? new LlmUnavailableError(
                  `The LLM stream stalled (no progress for ${Math.round(config.stallTimeoutMs / 1000)} s).`,
                )
              : new LlmSlowError(reason);
        ctl.abort(err);
        reject(err);
      };

      const tooSlow = (now: number): boolean => {
        if (!hasNext || config.minCharsPerSec <= 0 || contentAt === undefined) return false;
        if (now - contentAt < config.slowCheckAfterMs) return false;
        const cutoff = now - RATE_WINDOW_MS;
        while (samples.length > 1 && samples[1]!.t <= cutoff) samples.shift();
        const base = samples[0];
        if (!base) return false;
        const from = Math.max(base.t, cutoff);
        const spanMs = now - from;
        if (spanMs < MIN_RATE_SPAN_MS) return false;
        return (contentChars - base.c) / (spanMs / 1000) < config.minCharsPerSec;
      };

      const check = (): void => {
        const now = clock.now();
        if (budgetLeft !== undefined && now - startedAt >= budgetLeft) fail("budget");
        else if (waitingForPermit) return;
        else if (config.stallTimeoutMs > 0 && now - lastProgressAt >= config.stallTimeoutMs) fail("stall");
        else if (
          hasNext &&
          config.contentStartTimeoutMs > 0 &&
          contentChars === 0 &&
          now - startRef >= config.contentStartTimeoutMs
        )
          fail("content_start_timeout");
        else if (tooSlow(now)) fail("slow");
      };

      if (opts.signal) {
        onCallerAbort = () => {
          ctl.abort(opts.signal?.reason);
          reject(opts.signal?.reason);
        };
        if (opts.signal.aborted) {
          onCallerAbort();
          return;
        }
        opts.signal.addEventListener("abort", onCallerAbort, { once: true });
      }

      if (budgetLeft !== undefined) budgetTimer = t.setTimeout(() => fail("budget"), budgetLeft);

      const clearFirst = (): void => {
        if (firstTimer !== undefined) t.clearTimeout(firstTimer);
        firstTimer = undefined;
      };
      const armFirst = (): void => {
        clearFirst();
        if (!hasNext || config.firstTokenTimeoutMs <= 0 || firstAt !== undefined) return;
        firstTimer = t.setTimeout(() => {
          if (firstAt === undefined && !waitingForPermit) fail("first_token_timeout");
        }, config.firstTokenTimeoutMs);
      };
      armFirst();
      const onPermitWait = (): void => {
        waitingForPermit = true;
        clearFirst();
      };
      const onStart = (): void => {
        const now = clock.now();
        waitingForPermit = false;
        lastProgressAt = now;
        startRef = now;
        armFirst();
      };
      interval = t.setInterval(check, CHECK_INTERVAL_MS);

      const onProgress = (pr: LlmProgress): void => {
        const total = pr.contentChars + pr.reasoningChars;
        const now = clock.now();
        if (total > 0) abortRef.streamed = true;
        if (total < chars) {
          firstAt = undefined;
          contentAt = undefined;
          samples = [];
        }
        if (total !== chars) lastProgressAt = now;
        chars = total;
        if (total > 0 && firstAt === undefined) {
          firstAt = now;
          samples = [{ t: now, c: 0 }];
          if (firstTimer !== undefined) {
            t.clearTimeout(firstTimer);
            firstTimer = undefined;
          }
        }
        contentChars = pr.contentChars;
        if (pr.contentChars > 0 && contentAt === undefined) {
          contentAt = now;
          samples = [{ t: now, c: 0 }];
        }
        if (contentAt !== undefined && hasNext) samples.push({ t: now, c: contentChars });
        opts.onProgress?.(pr);
        check();
      };

      const onFailedUsage = (u: LlmFailedUsage): void => {
        abortRef.reported = true;
        cost?.recordLlm({
          provider: p.id,
          model: p.model,
          usage: u.usage,
          ...(u.costCr !== undefined ? { costCr: u.costCr } : {}),
        });
      };
      p.client
        .complete(req, { signal: ctl.signal, onProgress, onFailedUsage, onPermitWait, onStart })
        .then(resolve, reject);
    }).finally(cleanup);
  }
}
