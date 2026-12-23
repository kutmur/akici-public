export type QuotaKindName = "system";

export type CapacityName = "usd" | "cr";

export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly kind?: QuotaKindName,
    readonly retryAfterSec?: number,
    readonly capacity?: CapacityName,
  ) {
    super(message);
    this.name = "ApiFailure";
  }
}

export function isApiFailure(e: unknown): e is ApiFailure {
  return e instanceof ApiFailure;
}

function rec(v: unknown): Record<string, unknown> | undefined {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

export function parseRetryAfter(v: string | null | undefined): number | undefined {
  if (!v) return undefined;
  const n = Number(v.trim());
  return Number.isFinite(n) && n >= 0 ? Math.ceil(n) : undefined;
}

export function parseApiFailure(status: number, body: unknown, retryAfterHeader?: string | null): ApiFailure {
  const err = rec(rec(body)?.error);
  const code = typeof err?.code === "string" && err.code ? err.code : `HTTP_${status}`;
  const message = typeof err?.message === "string" ? err.message : "";
  const kind = err?.kind === "system" ? err.kind : undefined;
  const capacity = err?.capacity === "usd" || err?.capacity === "cr" ? err.capacity : undefined;
  const bodyRetry =
    typeof err?.retryAfterSec === "number" && Number.isFinite(err.retryAfterSec) && err.retryAfterSec >= 0
      ? Math.ceil(err.retryAfterSec)
      : undefined;
  return new ApiFailure(status, code, message, kind, parseRetryAfter(retryAfterHeader) ?? bodyRetry, capacity);
}
