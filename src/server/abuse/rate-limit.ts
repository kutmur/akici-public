import type { Clock } from "../../core/ports";
import type { RateLimiter } from "../../core/ports/abuse";

export interface MemoryRateLimiterOptions {
  limit: number;
  windowMs: number;
  clock: Clock;

  maxKeys?: number;

  sweepMs?: number;
}

export interface DisposableRateLimiter extends RateLimiter {
  dispose(): void;
}

export function createMemoryRateLimiter(opts: MemoryRateLimiterOptions): DisposableRateLimiter {
  const { limit, windowMs, clock } = opts;
  const maxKeys = opts.maxKeys ?? 50_000;
  const hits = new Map<string, number[]>();

  const prune = (stamps: number[], now: number): void => {
    const cutoff = now - windowMs;
    let i = 0;
    while (i < stamps.length && stamps[i]! <= cutoff) i++;
    if (i > 0) stamps.splice(0, i);
  };

  const sweep = (): void => {
    const now = clock.now();
    for (const [key, stamps] of hits) {
      prune(stamps, now);
      if (stamps.length === 0) hits.delete(key);
    }
  };

  const sweepMs = opts.sweepMs ?? Math.min(60_000, Math.max(1000, windowMs));
  const timer = sweepMs > 0 ? setInterval(sweep, sweepMs) : undefined;
  timer?.unref();

  return {
    hit(key) {
      const now = clock.now();
      const stamps = hits.get(key) ?? [];
      prune(stamps, now);

      hits.delete(key);
      hits.set(key, stamps);
      if (hits.size > maxKeys) {
        const oldest = hits.keys().next().value;
        if (oldest !== undefined) hits.delete(oldest);
      }
      if (stamps.length >= limit) {
        const wait = (stamps[0] ?? now) + windowMs - now;
        return { allowed: false, retryAfterSec: Math.max(1, Math.ceil(wait / 1000)) };
      }
      stamps.push(now);
      return { allowed: true, retryAfterSec: 0 };
    },
    dispose() {
      if (timer) clearInterval(timer);
    },
  };
}
