import {
  AppError,
  LlmAuthError,
  LlmRateLimitedError,
  LlmRequestError,
  LlmUnavailableError,
} from "../../../core/errors";
import { parseRetryAfter } from "../../../core/retry";
import { attachFailureInfo } from "../../llm/failure-info";

interface ParsedBody {
  status?: string;
  reasons: string[];
  retryDelayMs?: number;

  text: string;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function parseDuration(v: unknown): number | undefined {
  if (typeof v !== "string") return undefined;
  const m = /^(\d+(?:\.\d+)?)(ms|s)$/.exec(v.trim());
  if (!m) return undefined;
  const n = Number(m[1]);
  return Math.round(m[2] === "ms" ? n : n * 1000);
}

function parseBody(message: string, depth = 0): ParsedBody {
  const out: ParsedBody = { reasons: [], text: message };
  let json: unknown;
  try {
    json = JSON.parse(message);
  } catch {
    return out;
  }
  const err = isRecord(json) ? json.error : undefined;
  if (!isRecord(err)) return out;
  if (typeof err.status === "string") out.status = err.status;
  if (typeof err.message === "string") out.text = err.message;
  if (Array.isArray(err.details)) {
    for (const d of err.details) {
      if (!isRecord(d)) continue;
      if (typeof d.reason === "string") out.reasons.push(d.reason);
      const delay = parseDuration(d.retryDelay);
      if (delay !== undefined) out.retryDelayMs = delay;
    }
  }
  if (depth === 0 && out.text.trimStart().startsWith("{")) {
    const inner = parseBody(out.text, 1);
    if (inner.text !== out.text) {
      out.text = inner.text;
      if (inner.status !== undefined) out.status = inner.status;
      out.reasons.push(...inner.reasons);
      if (inner.retryDelayMs !== undefined) out.retryDelayMs = inner.retryDelayMs;
    }
  }
  return out;
}

function numericStatus(e: unknown): number | undefined {
  if (!isRecord(e)) return undefined;
  const s = e.status;
  return typeof s === "number" && Number.isFinite(s) ? s : undefined;
}

function headerValue(e: unknown, name: string): string | undefined {
  if (!isRecord(e)) return undefined;
  const h = e.headers;
  if (h instanceof Headers) return h.get(name) ?? undefined;
  if (isRecord(h)) {
    const v = h[name] ?? h[name.toLowerCase()];
    if (typeof v === "string") return v;
  }
  return undefined;
}

export function geminiStatusOf(e: unknown): number {
  return numericStatus(e) ?? 0;
}

export function toGeminiError(e: unknown, nowMs: number = Date.now()): AppError {
  if (e instanceof AppError) return e;
  const status = numericStatus(e);
  const body = parseBody(e instanceof Error ? e.message : "");
  const mapped = mapGeminiError(e, nowMs, status, body);
  return attachFailureInfo(mapped, {
    ...(status !== undefined ? { httpStatus: status } : {}),
    ...(body.status !== undefined ? { providerStatus: body.status } : {}),
    ...(mapped.retryAfterMs !== undefined ? { retryAfterMs: mapped.retryAfterMs } : {}),
    ...(body.text !== "" ? { detail: body.text } : {}),
  });
}

function mapGeminiError(e: unknown, nowMs: number, status: number | undefined, body: ParsedBody): AppError {
  const tag = status === undefined ? "network" : `HTTP ${status}`;

  const regionBlocked =
    status === 403 &&
    (body.reasons.some((r) => /LOCATION|REGION/i.test(r)) ||
      /location is not supported|unsupported (location|region)/i.test(body.text));
  if (regionBlocked) {
    return new LlmRequestError(`Gemini is not available in this region (${tag}).`, { code: "LLM_REGION_UNSUPPORTED" });
  }
  const authReason = body.reasons.some((r) => r === "API_KEY_INVALID" || r === "API_KEY_EXPIRED");
  if (status === 401 || status === 403 || authReason) {
    return new LlmAuthError(`Gemini rejected the system credentials (${tag}).`);
  }
  if (status === 404 || body.status === "NOT_FOUND") {
    return new LlmRequestError(`Gemini model or resource not found (${tag}).`, { code: "LLM_MODEL_NOT_FOUND" });
  }
  if (status === 429 || body.status === "RESOURCE_EXHAUSTED") {
    const retryAfterMs = body.retryDelayMs ?? parseRetryAfter(headerValue(e, "retry-after"), nowMs);
    return new LlmRateLimitedError(`Gemini rate limit hit (${tag}).`, { retryAfterMs });
  }
  if (status === undefined || status >= 500 || status === 408) {
    return new LlmUnavailableError(`Gemini is unavailable (${tag}).`);
  }
  return new LlmRequestError(`Gemini rejected the request (${tag}).`);
}
