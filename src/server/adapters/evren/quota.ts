import type { Clock, Logger } from "../../../core/ports";
import type { EvrenQuotaSnapshot } from "../../../shared/contracts";
import { evrenGet, type EvrenTarget } from "./diagnostics";

export const EVREN_DAILY_TOKEN_CAP = 25_000_000;
export const LOW_DAILY_QUOTA_RATIO = 0.1;
export const LOW_QUOTA_LOG_INTERVAL_MS = 10 * 60_000;
export const QUOTA_CACHE_TTL_MS = 60_000;

export class DailyQuotaWatch {
  private lastWarnAt: number | undefined;

  constructor(
    private capTokens: number = EVREN_DAILY_TOKEN_CAP,
    private readonly intervalMs: number = LOW_QUOTA_LOG_INTERVAL_MS,
  ) {}

  setCap(capTokens: number | undefined): void {
    if (capTokens !== undefined && Number.isFinite(capTokens) && capTokens > 0) this.capTokens = capTokens;
  }

  observe(remaining: number | undefined, nowMs: number, logger: Logger): void {
    if (remaining === undefined) return;
    const threshold = this.capTokens * LOW_DAILY_QUOTA_RATIO;
    if (remaining >= threshold) return;
    if (this.lastWarnAt !== undefined && nowMs - this.lastWarnAt < this.intervalMs) return;
    this.lastWarnAt = nowMs;
    logger.warn("evren.daily_quota_low", {
      dailyRemainingTokens: remaining,
      dailyCapTokens: this.capTokens,
      ratio: Math.round((remaining / this.capTokens) * 1000) / 1000,
    });
  }
}

const watches = new WeakMap<Clock, DailyQuotaWatch>();

export function sharedDailyQuotaWatch(clock: Clock): DailyQuotaWatch {
  let w = watches.get(clock);
  if (!w) {
    w = new DailyQuotaWatch();
    watches.set(clock, w);
  }
  return w;
}

export interface EvrenQuotaReader {
  configured: boolean;
  read(): Promise<EvrenQuotaSnapshot>;
}

export class EvrenQuotaUnavailableError extends Error {
  constructor(readonly status: number) {
    super(`The EVREN quota could not be read (status ${status}).`);
    this.name = "EvrenQuotaUnavailableError";
  }
}

function record(v: unknown): Record<string, unknown> | undefined {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined;
}

function text(v: unknown): string | undefined {
  return typeof v === "string" && v !== "" && v.length <= 64 ? v : undefined;
}

export function parseQuota(body: unknown, fetchedAt: string): EvrenQuotaSnapshot {
  const b = record(body) ?? {};
  const out: EvrenQuotaSnapshot = { fetchedAt };
  const set = <K extends keyof EvrenQuotaSnapshot>(key: K, value: EvrenQuotaSnapshot[K] | undefined): void => {
    if (value !== undefined) out[key] = value;
  };
  set("level", text(b.level));
  set("windowCapTokens", num(b.cap));
  set("windowUsedTokens", num(b.used_tokens));
  set("windowMinutes", num(b.window_minutes));
  set("windowResetAt", text(b.reset_at));
  set("dailyLimitTokens", num(b.daily_limit_tokens));
  set("dailyUsedTokens", num(b.daily_used_tokens));
  set("dailyRemainingTokens", num(b.daily_remaining_tokens));
  set("dailyResetAt", text(b.daily_reset_at));
  set("concurrentRequests", num(b.concurrent_requests));
  set("concurrencyLimit", num(b.concurrency_limit));
  return out;
}

export function createEvrenQuotaReader(deps: {
  target: EvrenTarget;
  clock: Clock;
  logger: Logger;
  ttlMs?: number;
  watch?: DailyQuotaWatch;
}): EvrenQuotaReader {
  const ttl = deps.ttlMs ?? QUOTA_CACHE_TTL_MS;
  let cached: { at: number; value: EvrenQuotaSnapshot } | undefined;
  let inflight: Promise<EvrenQuotaSnapshot> | undefined;
  const load = async (): Promise<EvrenQuotaSnapshot> => {
    const r = await evrenGet(deps.target, "/quota");
    if (!r.ok) {
      deps.logger.warn("evren.quota_unavailable", { status: r.status });
      throw new EvrenQuotaUnavailableError(r.status);
    }
    const now = deps.clock.now();
    const value = parseQuota(r.body, new Date(now).toISOString());
    cached = { at: now, value };
    deps.watch?.setCap(value.dailyLimitTokens);
    return value;
  };
  return {
    configured: true,
    read() {
      if (cached && deps.clock.now() - cached.at < ttl) return Promise.resolve(cached.value);
      inflight ??= load().finally(() => {
        inflight = undefined;
      });
      return inflight;
    },
  };
}

export const unconfiguredQuotaReader: EvrenQuotaReader = {
  configured: false,
  read: () => Promise.reject(new EvrenQuotaUnavailableError(0)),
};
