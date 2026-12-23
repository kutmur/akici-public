import { APIConnectionError, APIConnectionTimeoutError, APIError } from "openai";
import {
  AppError,
  LlmCapacityExhaustedError,
  LlmExecutionUnknownError,
  LlmRateLimitedError,
  LlmRequestError,
  LlmTermsNotAcceptedError,
  LlmUnavailableError,
  TtsRateLimitedError,
  TtsRequestError,
  TtsUnavailableError,
} from "../../../core/errors";
import type { Logger } from "../../../core/ports";
import { parseRetryAfter } from "../../../core/retry";
import { CAPACITY_MAX_COOLDOWN_MS, resetsAtOf } from "./capacity-retry";

const RATE_LIMIT_CODES = new Set([
  "rate_limit_exceeded",
  "token_rate_limit_exceeded",
  "concurrency_limit_exceeded",
  "fair_share_limit_exceeded",
]);
const BUSY_CODES = new Set(["model_capacity_exhausted", "auto_pool_exhausted", "service_busy", "query_canceled"]);
const ACCOUNT_CODES = new Set(["daily_token_limit_exceeded", "insufficient_credits"]);

function rec(v: unknown): Record<string, unknown> | undefined {
  return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : undefined;
}
function str(v: unknown): string | undefined {
  return typeof v === "string" && v !== "" ? v : undefined;
}

function errorFields(err: APIError): { code?: string; message?: string; resetsAtMs?: number } {
  const body = rec(err.error);
  const inner = rec(body?.error) ?? body;
  return { code: str(err.code) ?? str(inner?.code), message: str(inner?.message), resetsAtMs: resetsAtOf(inner) };
}

function header(err: APIError, name: string): string | undefined {
  return err.headers?.get(name) ?? undefined;
}

export function toLlmError(err: unknown, nowMs: number): AppError {
  if (err instanceof AppError) return err;
  if (err instanceof APIConnectionTimeoutError) {
    return new LlmExecutionUnknownError("The EVREN request timed out; it may still have run server-side.", {
      cause: err,
    });
  }
  if (err instanceof APIConnectionError) {
    return new LlmUnavailableError(`Could not reach EVREN: ${err.message}`, { cause: err });
  }
  if (!(err instanceof APIError)) {
    return new LlmRequestError(err instanceof Error ? err.message : String(err), { cause: err });
  }
  const { code, message, resetsAtMs } = errorFields(err);
  const requestId = header(err, "x-request-id") ?? err.requestID ?? undefined;
  const detail = [message ?? err.message, requestId ? `(request id ${requestId})` : undefined]
    .filter(Boolean)
    .join(" ");
  const retryAfterMs = parseRetryAfter(header(err, "retry-after"), nowMs);
  const base = { code, cause: err };

  if (code === "terms_not_accepted") return new LlmTermsNotAcceptedError(undefined, base);
  if (code !== undefined && ACCOUNT_CODES.has(code)) {
    const reqPart = requestId ? ` (request id ${requestId})` : "";
    return new LlmCapacityExhaustedError(code, `The EVREN account capacity is exhausted (${code})${reqPart}.`, {
      cause: err,
      resetsAtMs,
    });
  }
  if (code === "execution_unknown") {
    return new LlmExecutionUnknownError(
      `EVREN could not confirm whether the request ran: ${detail}. Check GET /v1/requests/{id} before retrying.`,
      base,
    );
  }
  if (code !== undefined && RATE_LIMIT_CODES.has(code)) {
    const resetMs =
      code === "token_rate_limit_exceeded" && resetsAtMs !== undefined ? Math.max(0, resetsAtMs - nowMs) : undefined;
    const wait = retryAfterMs ?? resetMs;
    return new LlmRateLimitedError(`EVREN rate limit (${code}): ${detail}`, {
      ...base,
      retryAfterMs:
        code === "token_rate_limit_exceeded" && wait !== undefined ? Math.min(wait, CAPACITY_MAX_COOLDOWN_MS) : wait,
    });
  }
  if (code !== undefined && BUSY_CODES.has(code)) {
    return new LlmUnavailableError(`EVREN is busy (${code}): ${detail}`, { ...base, retryAfterMs });
  }
  if (code === undefined && err.status === 429) {
    return new LlmRateLimitedError(`EVREN rate limit: ${detail}`, { ...base, retryAfterMs });
  }
  if (code === undefined && (err.status === undefined || err.status >= 500)) {
    return new LlmUnavailableError(`EVREN error ${err.status ?? "in stream"}: ${detail}`, { ...base, retryAfterMs });
  }
  return new LlmRequestError(`EVREN rejected the request${code ? ` (${code})` : ""}: ${detail}`, base);
}

export function reportAccountExhausted(
  e: AppError,
  logger: Logger,
  fields: { endpoint: string; model?: string },
): void {
  if (!(e instanceof LlmCapacityExhaustedError)) return;
  const requestId = e.cause instanceof APIError ? (header(e.cause, "x-request-id") ?? e.cause.requestID) : undefined;
  const out = {
    ...fields,
    code: e.providerCode,
    ...(requestId ? { requestId } : {}),
    ...(e.resetsAtMs !== undefined ? { resetsAt: new Date(e.resetsAtMs).toISOString() } : {}),
  };
  if (e.providerCode === "insufficient_credits") logger.error("evren.insufficient_credits", out);
  else logger.warn("evren.daily_token_limit", out);
}

export function classifyLlmError(err: unknown, nowMs: number = Date.now()): { retry: boolean; afterMs?: number } {
  const e = toLlmError(err, nowMs);
  return { retry: e.retryable, afterMs: e.retryAfterMs };
}

export function toTtsError(err: unknown, nowMs: number): AppError {
  if (err instanceof AppError && err.stage === "tts") return err;
  const e = toLlmError(err, nowMs);
  const details = { retryAfterMs: e.retryAfterMs, cause: err };
  const msg = e.message;
  if (e instanceof LlmCapacityExhaustedError) {
    return new LlmCapacityExhaustedError(e.providerCode, msg, { stage: "tts", cause: err, resetsAtMs: e.resetsAtMs });
  }
  if (e instanceof LlmRateLimitedError) return new TtsRateLimitedError(msg, details);
  if (e instanceof LlmUnavailableError) return new TtsUnavailableError(msg, details);
  if (err instanceof APIConnectionTimeoutError) {
    return new TtsUnavailableError("The EVREN speech request timed out.", details);
  }
  return new TtsRequestError(msg, details);
}

export function classifyTtsError(err: unknown, nowMs: number = Date.now()): { retry: boolean; afterMs?: number } {
  const e = toTtsError(err, nowMs);
  return { retry: e.retryable, afterMs: e.retryAfterMs };
}
