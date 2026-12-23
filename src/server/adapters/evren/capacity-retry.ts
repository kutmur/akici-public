import { APIError } from "openai";
import type { Clock, Logger } from "../../../core/ports";
import type { PermitSource, ReleasePermit } from "../../../core/priority-limiter";
import { parseRetryAfter } from "../../../core/retry";
import { systemClock } from "../clock";

export const CAPACITY_CODES: ReadonlySet<string> = new Set([
  "concurrency_limit_exceeded",
  "fair_share_limit_exceeded",
  "token_rate_limit_exceeded",
  "model_capacity_exhausted",
  "auto_pool_exhausted",
  "service_busy",
]);

const CAPPED_RESET_CODES: ReadonlySet<string> = new Set(["token_rate_limit_exceeded"]);

export const CAPACITY_MIN_WAIT_MS = 500;
export const CAPACITY_MAX_WAIT_MS = 3000;
export const CAPACITY_DEFAULT_BUDGET_MS = 120_000;
const MAX_ATTEMPTS = 12;
const RESETS_JITTER_MS = 250;
export const CAPACITY_MAX_COOLDOWN_MS = 60_000;

export class CapacityGate {
  private until = 0;

  note(untilMs: number): void {
    if (untilMs > this.until) this.until = untilMs;
  }

  remainingMs(nowMs: number): number {
    return Math.max(0, this.until - nowMs);
  }
}

const gates = new WeakMap<Clock, CapacityGate>();

export function sharedCapacityGate(clock: Clock): CapacityGate {
  let g = gates.get(clock);
  if (!g) {
    g = new CapacityGate();
    gates.set(clock, g);
  }
  return g;
}

export interface CapacityInfo {
  code: string;
  status: number;
  resetsAtMs?: number;
  retryAfterMs?: number;
}

export interface CapacityRetryDeps {
  endpoint: string;
  logger: Logger;
  clock?: Clock;
  random?: () => number;
  maxTotalWaitMs?: number;
  signal?: AbortSignal;
  gate?: CapacityGate;
  permits?: PermitSource;
  onPermitWait?: () => void;
  onStart?: () => void;
}

function rec(v: unknown): Record<string, unknown> | undefined {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

export function resetsAtOf(inner: Record<string, unknown> | undefined): number | undefined {
  const raw = rec(inner?.evren)?.resets_at;
  if (typeof raw === "number" && Number.isFinite(raw)) return raw < 1e12 ? raw * 1000 : raw;
  if (typeof raw === "string" && raw.trim() !== "") {
    const t = Date.parse(raw);
    return Number.isNaN(t) ? undefined : t;
  }
  return undefined;
}

export function capacityOf(
  status: number | undefined,
  body: unknown,
  codeHint?: string,
  retryAfterHeader?: string | null,
  nowMs: number = Date.now(),
): CapacityInfo | undefined {
  if (status !== 429 && status !== 503) return undefined;
  const root = rec(body);
  const inner = rec(root?.error) ?? root;
  const code = typeof inner?.code === "string" ? inner.code : codeHint;
  if (code === undefined || !CAPACITY_CODES.has(code)) return undefined;
  return { code, status, resetsAtMs: resetsAtOf(inner), retryAfterMs: parseRetryAfter(retryAfterHeader, nowMs) };
}

export function capacityOfError(err: unknown): CapacityInfo | undefined {
  if (!(err instanceof APIError)) return undefined;
  return capacityOf(
    err.status,
    err.error,
    typeof err.code === "string" ? err.code : undefined,
    err.headers?.get("retry-after"),
  );
}

export function isCapacityFailure(err: unknown): boolean {
  if (capacityOfError(err) !== undefined) return true;
  return err instanceof Error && capacityOfError(err.cause) !== undefined;
}

export function capacityWaitMs(info: CapacityInfo, nowMs: number, random: () => number): number {
  const raw = info.resetsAtMs !== undefined ? info.resetsAtMs - nowMs : info.retryAfterMs;
  const hint = raw !== undefined && CAPPED_RESET_CODES.has(info.code) ? Math.min(raw, CAPACITY_MAX_COOLDOWN_MS) : raw;
  if (hint !== undefined) return Math.round(Math.max(CAPACITY_MIN_WAIT_MS, hint) + random() * RESETS_JITTER_MS);
  return Math.round(CAPACITY_MIN_WAIT_MS + random() * (CAPACITY_MAX_WAIT_MS - CAPACITY_MIN_WAIT_MS));
}

async function loop<T>(
  run: (attempt: number) => Promise<T>,
  detect: (outcome: { value: T } | { error: unknown }) => Promise<CapacityInfo | undefined>,
  deps: CapacityRetryDeps,
  discard?: (value: T) => void,
): Promise<T> {
  const clock = deps.clock ?? systemClock;
  const random = deps.random ?? Math.random;
  const budget = deps.maxTotalWaitMs ?? CAPACITY_DEFAULT_BUDGET_MS;
  const gate = deps.gate ?? sharedCapacityGate(clock);
  let waited = 0;
  const takePermit = async (permits: PermitSource): Promise<ReleasePermit> => {
    for (;;) {
      deps.onPermitWait?.();
      const release = await permits.acquire(deps.signal);
      const cooldown = gate.remainingMs(clock.now());
      if (cooldown === 0) return release;
      const gateWait = Math.round(cooldown + random() * RESETS_JITTER_MS);
      if (waited + gateWait > budget) return release;
      release();
      waited += gateWait;
      await clock.sleep(gateWait, deps.signal);
    }
  };
  for (let attempt = 1; ; attempt++) {
    deps.signal?.throwIfAborted();
    const cooldown = gate.remainingMs(clock.now());
    if (cooldown > 0) {
      const gateWait = Math.round(cooldown + random() * RESETS_JITTER_MS);
      if (waited + gateWait <= budget) {
        waited += gateWait;
        await clock.sleep(gateWait, deps.signal);
      }
    }
    const release = deps.permits ? await takePermit(deps.permits) : undefined;
    let outcome: { value: T } | { error: unknown };
    let info: CapacityInfo | undefined;
    try {
      deps.onStart?.();
      try {
        outcome = { value: await run(attempt) };
      } catch (error) {
        if (deps.signal?.aborted) throw error;
        outcome = { error };
      }
      info = await detect(outcome);
    } finally {
      release?.();
    }
    const settle = (): T => {
      if ("error" in outcome) throw outcome.error;
      return outcome.value;
    };
    if (!info || attempt >= MAX_ATTEMPTS) return settle();
    const waitMs = capacityWaitMs(info, clock.now(), random);
    gate.note(clock.now() + Math.min(waitMs, CAPACITY_MAX_COOLDOWN_MS));
    if (waited + waitMs > budget) return settle();
    if ("value" in outcome) discard?.(outcome.value);
    deps.logger.warn("evren.retry", { endpoint: deps.endpoint, code: info.code, attempt, waitMs });
    waited += waitMs;
    await clock.sleep(waitMs, deps.signal);
  }
}

export function withCapacityRetry<T>(run: (attempt: number) => Promise<T>, deps: CapacityRetryDeps): Promise<T> {
  return loop(run, async (o) => ("error" in o ? capacityOfError(o.error) : undefined), deps);
}

export function fetchWithCapacityRetry(
  run: (attempt: number) => Promise<Response>,
  deps: CapacityRetryDeps,
): Promise<Response> {
  return loop(
    run,
    async (o) => {
      if ("error" in o) return undefined;
      const res = o.value;
      if (res.status !== 429 && res.status !== 503) return undefined;
      const body: unknown = await res
        .clone()
        .json()
        .catch(() => undefined);
      return capacityOf(res.status, body, undefined, res.headers.get("retry-after"), (deps.clock ?? systemClock).now());
    },
    deps,
    (res) => void res.body?.cancel().catch(() => undefined),
  );
}
