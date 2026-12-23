import type { Clock } from "./ports";

export interface RetryOptions {
  classify(err: unknown): { retry: boolean; afterMs?: number };
  maxAttempts: number;
  baseMs: number;
  capMs: number;
  clock: Clock;
  signal?: AbortSignal;
  random?: () => number;
  onRetry?(info: { attempt: number; delayMs: number; error: unknown }): void;
}

export async function withRetry<T>(fn: (attempt: number) => Promise<T>, opts: RetryOptions): Promise<T> {
  const random = opts.random ?? Math.random;
  for (let attempt = 1; ; attempt++) {
    opts.signal?.throwIfAborted();
    try {
      return await fn(attempt);
    } catch (error) {
      if (opts.signal?.aborted) throw opts.signal.reason;
      const verdict = opts.classify(error);
      if (!verdict.retry || attempt >= opts.maxAttempts) throw error;
      const delayMs =
        verdict.afterMs !== undefined
          ? Math.max(verdict.afterMs, 0)
          : random() * Math.min(opts.capMs, opts.baseMs * 2 ** (attempt - 1));
      opts.onRetry?.({ attempt, delayMs, error });
      await opts.clock.sleep(delayMs, opts.signal);
    }
  }
}

export function parseRetryAfter(header: string | null | undefined, nowMs: number): number | undefined {
  if (header == null) return undefined;
  const v = header.trim();
  if (v === "") return undefined;
  if (/^\d+(\.\d+)?$/.test(v)) return Math.round(Number(v) * 1000);
  const date = Date.parse(v);
  if (Number.isNaN(date)) return undefined;
  return Math.max(date - nowMs, 0);
}
