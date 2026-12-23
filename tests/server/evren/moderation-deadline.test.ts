import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PermitSource } from "../../../src/core/priority-limiter";
import { createEvrenDecider } from "../../../src/server/adapters/evren/decision";
import { createEvrenModerator } from "../../../src/server/adapters/evren/moderation";
import { advanceUntil, fakeAbortTimeouts, sleepOrAbort } from "../../support/fake-timeouts";
import { memoryLogger } from "./helpers";

const TIMEOUT_MS = 15_000;
const SUBMIT_DEADLINE_MS = 20_000;
const PERMIT_DELAY_MS = 9_000;
const FETCH_DELAY_MS = 14_000;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  fakeAbortTimeouts();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const capacity429 = (): Response =>
  new Response(JSON.stringify({ error: { code: "concurrency_limit_exceeded", message: "busy" } }), {
    status: 429,
    headers: { "content-type": "application/json", "retry-after": "3" },
  });

function slowPermits(delayMs: number): PermitSource & { acquired: () => number } {
  let n = 0;
  return {
    acquired: () => n,
    async acquire(signal) {
      await sleepOrAbort(delayMs, signal);
      n++;
      return () => undefined;
    },
  };
}

function slowCapacityFetch(delayMs: number): { fetch: typeof fetch; calls: () => number } {
  let n = 0;
  const f: typeof fetch = async (_input, init) => {
    n++;
    await sleepOrAbort(delayMs, init?.signal ?? undefined);
    return capacity429();
  };
  return { fetch: f, calls: () => n };
}

const neverGranted: PermitSource = {
  acquire: (signal) =>
    new Promise((_, reject) => {
      signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
    }),
};

function moderator(f: typeof fetch, permits: PermitSource) {
  const log = memoryLogger();
  const m = createEvrenModerator({
    config: { apiKey: "k", baseUrl: "https://evren.test/v1" },
    model: "g",
    timeoutMs: TIMEOUT_MS,
    fetch: f,
    logger: log.logger,
    random: () => 0,
    permits,
  });
  return { m, log };
}

async function timed<T>(run: () => Promise<T>): Promise<{ value: T; elapsedMs: number }> {
  const started = Date.now();
  let value: T | undefined;
  let settled = false;
  let endedAt = started;
  const p = run().then((v) => {
    value = v;
    settled = true;
    endedAt = Date.now();
  });
  await advanceUntil(() => settled, 250, 300_000);
  await p;
  expect(settled).toBe(true);
  return { value: value as T, elapsedMs: endedAt - started };
}

describe("EVREN moderation overall deadline", () => {
  it("bounds slow permits plus capacity retries to the overall moderation deadline", async () => {
    const ff = slowCapacityFetch(FETCH_DELAY_MS);
    const permits = slowPermits(PERMIT_DELAY_MS);
    const { m } = moderator(ff.fetch, permits);
    const { value, elapsedMs } = await timed(() => m.check("hello"));
    expect(value.status).toBe("unavailable");
    expect(elapsedMs).toBeLessThanOrEqual(2 * TIMEOUT_MS);
    expect(ff.calls()).toBeGreaterThanOrEqual(1);
  });

  it("stops at the caller deadline when it is shorter than the moderation deadline", async () => {
    const ff = slowCapacityFetch(FETCH_DELAY_MS);
    const { m } = moderator(ff.fetch, slowPermits(PERMIT_DELAY_MS));
    const caller = AbortSignal.timeout(SUBMIT_DEADLINE_MS);
    const { value, elapsedMs } = await timed(() => m.check("hello", caller));
    expect(value.status).toBe("unavailable");
    expect(elapsedMs).toBeLessThanOrEqual(SUBMIT_DEADLINE_MS);
  });

  it("reports busy without calling EVREN when no permit is granted before the deadline", async () => {
    const ff = slowCapacityFetch(FETCH_DELAY_MS);
    const { m, log } = moderator(ff.fetch, neverGranted);
    const { value, elapsedMs } = await timed(() => m.check("hello"));
    expect(value).toEqual({ status: "unavailable", reason: "busy" });
    expect(elapsedMs).toBeLessThanOrEqual(2 * TIMEOUT_MS);
    expect(ff.calls()).toBe(0);
    expect(log.lines.some((l) => l.msg === "moderation.busy")).toBe(true);
  });

  it("returns the verdict when permits and EVREN answer within the deadline", async () => {
    const replies = [
      () => capacity429(),
      () => new Response(JSON.stringify({ results: [{ flagged: false, categories: {} }] }), { status: 200 }),
    ];
    const f: typeof fetch = async () => {
      const next = replies.shift();
      if (!next) throw new Error("unexpected extra moderation call");
      return next();
    };
    const { m } = moderator(f, slowPermits(1_000));
    const { value, elapsedMs } = await timed(() => m.check("hello"));
    expect(value).toEqual({ status: "passed" });
    expect(elapsedMs).toBeLessThanOrEqual(2 * TIMEOUT_MS);
  });
});

describe("EVREN intent decision overall deadline", () => {
  it("rejects within its timeout when permits and capacity retries are slow", async () => {
    const ff = slowCapacityFetch(FETCH_DELAY_MS);
    const d = createEvrenDecider({
      config: { apiKey: "k", baseUrl: "https://evren.test/v1" },
      model: "m",
      timeoutMs: TIMEOUT_MS,
      fetch: ff.fetch,
      logger: memoryLogger().logger,
      random: () => 0,
      permits: slowPermits(PERMIT_DELAY_MS),
    });
    const { value, elapsedMs } = await timed(() =>
      d.decide("hi").then(
        () => "resolved",
        () => "rejected",
      ),
    );
    expect(value).toBe("rejected");
    expect(elapsedMs).toBeLessThanOrEqual(TIMEOUT_MS);
  });

  it("rejects at the caller deadline while waiting for a permit", async () => {
    const ff = slowCapacityFetch(FETCH_DELAY_MS);
    const d = createEvrenDecider({
      config: { apiKey: "k", baseUrl: "https://evren.test/v1" },
      model: "m",
      timeoutMs: TIMEOUT_MS,
      fetch: ff.fetch,
      logger: memoryLogger().logger,
      random: () => 0,
      permits: neverGranted,
    });
    const caller = AbortSignal.timeout(5_000);
    const { value, elapsedMs } = await timed(() =>
      d.decide("hi", caller).then(
        () => "resolved",
        () => "rejected",
      ),
    );
    expect(value).toBe("rejected");
    expect(elapsedMs).toBeLessThanOrEqual(5_000);
    expect(ff.calls()).toBe(0);
  });
});
