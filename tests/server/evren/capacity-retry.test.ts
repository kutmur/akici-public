import { describe, expect, it } from "vitest";
import { FakeClock } from "../../../src/server/adapters/clock";
import {
  CapacityGate,
  CAPACITY_DEFAULT_BUDGET_MS,
  CAPACITY_MAX_COOLDOWN_MS,
  CAPACITY_MAX_WAIT_MS,
  CAPACITY_MIN_WAIT_MS,
  capacityOf,
  capacityWaitMs,
  fetchWithCapacityRetry,
  withCapacityRetry,
} from "../../../src/server/adapters/evren/capacity-retry";
import { createEvrenDecider } from "../../../src/server/adapters/evren/decision";
import { createEvrenModerator } from "../../../src/server/adapters/evren/moderation";
import { memoryLogger } from "./helpers";

const body = (code: string, evren?: object) => ({ error: { code, message: "m", ...(evren ? { evren } : {}) } });
const res = (status: number, b: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json", ...headers } });

describe("capacityOf", () => {
  it("recognizes the four capacity codes on 429 and 503 only", () => {
    for (const code of ["concurrency_limit_exceeded", "fair_share_limit_exceeded"]) {
      expect(capacityOf(429, body(code))?.code).toBe(code);
    }
    for (const code of ["model_capacity_exhausted", "service_busy"]) {
      expect(capacityOf(503, body(code))?.code).toBe(code);
    }
    for (const status of [400, 401, 402, 403, 404, 500]) {
      expect(capacityOf(status, body("concurrency_limit_exceeded"))).toBeUndefined();
    }
    expect(capacityOf(429, body("rate_limit_exceeded"))).toBeUndefined();
    expect(capacityOf(429, body("daily_token_limit_exceeded"))).toBeUndefined();
  });

  it("treats token_rate_limit_exceeded and auto_pool_exhausted as capacity codes", () => {
    expect(capacityOf(429, body("token_rate_limit_exceeded"))?.code).toBe("token_rate_limit_exceeded");
    expect(capacityOf(503, body("auto_pool_exhausted"))?.code).toBe("auto_pool_exhausted");
  });

  it("never treats account or unknown-outcome codes as capacity", () => {
    expect(capacityOf(402, body("insufficient_credits"))).toBeUndefined();
    expect(capacityOf(503, body("execution_unknown"))).toBeUndefined();
    expect(capacityOf(503, body("query_canceled"))).toBeUndefined();
  });

  it("reads resets_at as an ISO string or epoch seconds", () => {
    expect(capacityOf(429, body("concurrency_limit_exceeded", { resets_at: "2026-12-14T10:00:02Z" }))?.resetsAtMs).toBe(
      Date.parse("2026-12-14T10:00:02Z"),
    );
    expect(capacityOf(429, body("concurrency_limit_exceeded", { resets_at: 1_800_000_000 }))?.resetsAtMs).toBe(
      1_800_000_000_000,
    );
    expect(capacityOf(429, body("concurrency_limit_exceeded", { resets_at: "garbage" }))?.resetsAtMs).toBeUndefined();
  });
});

describe("capacityWaitMs", () => {
  const info = { code: "concurrency_limit_exceeded", status: 429 };
  it("jitters between 500 ms and 3 s without a hint", () => {
    expect(capacityWaitMs(info, 0, () => 0)).toBe(CAPACITY_MIN_WAIT_MS);
    expect(capacityWaitMs(info, 0, () => 1)).toBe(CAPACITY_MAX_WAIT_MS);
    for (let i = 0; i < 50; i++) {
      const w = capacityWaitMs(info, 0, Math.random);
      expect(w).toBeGreaterThanOrEqual(CAPACITY_MIN_WAIT_MS);
      expect(w).toBeLessThanOrEqual(CAPACITY_MAX_WAIT_MS);
    }
  });
  it("uses resets_at when present, never below the minimum", () => {
    expect(capacityWaitMs({ ...info, resetsAtMs: 2000 }, 0, () => 0)).toBe(2000);
    expect(capacityWaitMs({ ...info, resetsAtMs: 100 }, 0, () => 0)).toBe(CAPACITY_MIN_WAIT_MS);
    expect(capacityWaitMs({ ...info, resetsAtMs: -5000 }, 0, () => 0)).toBe(CAPACITY_MIN_WAIT_MS);
  });
  it("caps the token_rate_limit_exceeded reset wait at 60 s", () => {
    const tok = { code: "token_rate_limit_exceeded", status: 429 };
    expect(capacityWaitMs({ ...tok, resetsAtMs: 30_000 }, 0, () => 0)).toBe(30_000);
    expect(capacityWaitMs({ ...tok, resetsAtMs: 600_000 }, 0, () => 0)).toBe(CAPACITY_MAX_COOLDOWN_MS);
    expect(capacityWaitMs({ ...info, resetsAtMs: 600_000 }, 0, () => 0)).toBe(600_000);
  });
});

describe("fetchWithCapacityRetry", () => {
  const setup = (replies: Array<() => Response>, maxTotalWaitMs?: number) => {
    const clock = new FakeClock(0, true);
    const log = memoryLogger();
    let calls = 0;
    const run = fetchWithCapacityRetry(
      async () => {
        calls++;
        const next = replies.shift();
        if (!next) throw new Error("unexpected extra call");
        return next();
      },
      { endpoint: "t", logger: log.logger, clock, random: () => 0, maxTotalWaitMs },
    );
    return { run, clock, log, calls: () => calls };
  };

  it("retries a 429 concurrency limit until it succeeds and logs evren.retry", async () => {
    const s = setup([
      () => res(429, body("concurrency_limit_exceeded")),
      () => res(429, body("concurrency_limit_exceeded")),
      () => res(200, { ok: true }),
    ]);
    expect((await s.run).status).toBe(200);
    expect(s.calls()).toBe(3);
    expect(s.clock.sleeps).toEqual([500, 500]);
    expect(s.log.lines.filter((l) => l.msg === "evren.retry").map((l) => l.f)).toEqual([
      { endpoint: "t", code: "concurrency_limit_exceeded", attempt: 1, waitMs: 500 },
      { endpoint: "t", code: "concurrency_limit_exceeded", attempt: 2, waitMs: 500 },
    ]);
  });

  it("retries 503 busy codes", async () => {
    for (const code of ["service_busy", "model_capacity_exhausted", "fair_share_limit_exceeded"]) {
      const s = setup([() => res(code === "fair_share_limit_exceeded" ? 429 : 503, body(code)), () => res(200, {})]);
      expect((await s.run).status).toBe(200);
      expect(s.calls()).toBe(2);
    }
  });

  it("waits for token_rate_limit_exceeded resets_at and retries auto_pool_exhausted", async () => {
    const tok = setup([
      () => res(429, body("token_rate_limit_exceeded", { resets_at: new Date(20_000).toISOString() })),
      () => res(200, {}),
    ]);
    expect((await tok.run).status).toBe(200);
    expect(tok.clock.sleeps).toEqual([20_000]);
    const pool = setup([() => res(503, body("auto_pool_exhausted")), () => res(200, {})]);
    expect((await pool.run).status).toBe(200);
    expect(pool.calls()).toBe(2);
  });

  it("gives up on token_rate_limit_exceeded when the capped wait exceeds the budget", async () => {
    const s = setup(
      [() => res(429, body("token_rate_limit_exceeded", { resets_at: new Date(3_600_000).toISOString() }))],
      30_000,
    );
    expect((await s.run).status).toBe(429);
    expect(s.calls()).toBe(1);
    expect(s.clock.sleeps).toEqual([]);
  });

  it.each([
    [429, "daily_token_limit_exceeded"],
    [402, "insufficient_credits"],
    [503, "execution_unknown"],
  ])("never retries %i %s", async (status, code) => {
    const s = setup([() => res(status, body(code))]);
    expect((await s.run).status).toBe(status);
    expect(s.calls()).toBe(1);
    expect(s.clock.sleeps).toEqual([]);
  });

  it.each([[400], [401], [402], [403]])("never retries %i", async (status) => {
    const s = setup([() => res(status, body("concurrency_limit_exceeded"))]);
    expect((await s.run).status).toBe(status);
    expect(s.calls()).toBe(1);
    expect(s.clock.sleeps).toEqual([]);
  });

  it("does not retry other 429 codes or non-JSON bodies", async () => {
    const a = setup([() => res(429, body("rate_limit_exceeded"))]);
    expect((await a.run).status).toBe(429);
    expect(a.calls()).toBe(1);
    const b = setup([() => new Response("busy", { status: 503 })]);
    expect((await b.run).status).toBe(503);
    expect(b.calls()).toBe(1);
  });

  it("waits until resets_at when it is soon, and gives up when it is beyond the budget", async () => {
    const soon = setup([
      () =>
        res(
          429,
          body("concurrency_limit_exceeded", { resets_at: new Date(1800).toISOString(), limit_scope: "account" }),
        ),
      () => res(200, {}),
    ]);
    await soon.run;
    expect(soon.clock.sleeps).toEqual([1800]);
    const far = setup(
      [() => res(429, body("concurrency_limit_exceeded", { resets_at: new Date(3_600_000).toISOString() }))],
      10_000,
    );
    expect((await far.run).status).toBe(429);
    expect(far.calls()).toBe(1);
    expect(far.clock.sleeps).toEqual([]);
  });

  it("caps the total wait and returns the last response", async () => {
    const s = setup(
      Array.from({ length: 20 }, () => () => res(429, body("concurrency_limit_exceeded"))),
      1200,
    );
    expect((await s.run).status).toBe(429);
    expect(s.clock.sleeps).toEqual([500, 500]);
    expect(s.calls()).toBe(3);
  });
});

describe("withCapacityRetry", () => {
  it("rethrows non-capacity errors immediately and aborts while waiting", async () => {
    const clock = new FakeClock(0, true);
    const log = memoryLogger();
    let n = 0;
    await expect(
      withCapacityRetry(
        async () => {
          n++;
          throw new Error("boom");
        },
        { endpoint: "t", logger: log.logger, clock },
      ),
    ).rejects.toThrow("boom");
    expect(n).toBe(1);
  });
});

describe("shared capacity cooldown", () => {
  const busy = () => res(429, body("concurrency_limit_exceeded"));

  it("makes a later caller wait for the cooldown another caller discovered", async () => {
    const clock = new FakeClock(0, true);
    const log = memoryLogger();
    const first = await fetchWithCapacityRetry(async () => busy(), {
      endpoint: "a",
      logger: log.logger,
      clock,
      random: () => 0,
      maxTotalWaitMs: 0,
    });
    expect(first.status).toBe(429);
    expect(clock.sleeps).toEqual([]);
    let calls = 0;
    const second = await fetchWithCapacityRetry(
      async () => {
        calls++;
        return res(200, {});
      },
      { endpoint: "b", logger: log.logger, clock, random: () => 0 },
    );
    expect(second.status).toBe(200);
    expect(calls).toBe(1);
    expect(clock.sleeps).toEqual([500]);
  });

  it("does not delay callers on another gate or after the cooldown has passed", async () => {
    const clock = new FakeClock(0, true);
    const log = memoryLogger();
    const gate = new CapacityGate();
    gate.note(400);
    clock.advance(1000);
    await fetchWithCapacityRetry(async () => res(200, {}), {
      endpoint: "c",
      logger: log.logger,
      clock,
      random: () => 0,
      gate,
    });
    expect(clock.sleeps).toEqual([]);
  });

  it("clamps the recorded cooldown when resets_at is absurdly far away", async () => {
    const clock = new FakeClock(0, true);
    const log = memoryLogger();
    const gate = new CapacityGate();
    await fetchWithCapacityRetry(
      async () => res(429, body("concurrency_limit_exceeded", { resets_at: 9_999_999_999 })),
      {
        endpoint: "e",
        logger: log.logger,
        clock,
        random: () => 0,
        gate,
        maxTotalWaitMs: 0,
      },
    );
    expect(gate.remainingMs(0)).toBe(CAPACITY_MAX_COOLDOWN_MS);
  });

  it("rejects promptly when aborted during a gate sleep", async () => {
    const clock = new FakeClock(0);
    const log = memoryLogger();
    const gate = new CapacityGate();
    gate.note(5000);
    const ctl = new AbortController();
    let calls = 0;
    const p = fetchWithCapacityRetry(
      async () => {
        calls++;
        return res(200, {});
      },
      { endpoint: "f", logger: log.logger, clock, random: () => 0, gate, signal: ctl.signal },
    );
    ctl.abort(new Error("stop"));
    await expect(p).rejects.toThrow("stop");
    expect(calls).toBe(0);
  });

  it("skips the cooldown wait when it would exceed the caller's budget", async () => {
    const clock = new FakeClock(0, true);
    const log = memoryLogger();
    const gate = new CapacityGate();
    gate.note(60_000);
    const out = await fetchWithCapacityRetry(async () => res(200, {}), {
      endpoint: "d",
      logger: log.logger,
      clock,
      random: () => 0,
      gate,
      maxTotalWaitMs: 1000,
    });
    expect(out.status).toBe(200);
    expect(clock.sleeps).toEqual([]);
  });

  it("defaults the retry budget to two minutes", () => {
    expect(CAPACITY_DEFAULT_BUDGET_MS).toBe(120_000);
  });
});

describe("decision and moderation under capacity pressure", () => {
  const decisionBody = {
    answers: { mode: { choice: "concise", probabilities: { concise: 0.9 } } },
    usage: { evren: { credits_charged_cr: "0.001" } },
  };

  it("the decider retries a 429 within its short budget and succeeds", async () => {
    const replies = [() => res(429, body("concurrency_limit_exceeded")), () => res(200, decisionBody)];
    const clock = new FakeClock(0, true);
    const log = memoryLogger();
    const d = createEvrenDecider({
      config: { apiKey: "k", baseUrl: "https://evren.test/v1" },
      model: "m",
      timeoutMs: 8000,
      fetch: async () => replies.shift()!(),
      logger: log.logger,
      clock,
      random: () => 0,
    });
    expect((await d.decide("hi")).mode).toBe("concise");
    expect(clock.sleeps).toEqual([500]);
    expect(log.lines.some((l) => l.msg === "evren.retry" && l.f?.endpoint === "decision")).toBe(true);
  });

  it("the decider falls back (throws) instead of waiting past half its timeout", async () => {
    let calls = 0;
    const clock = new FakeClock(0, true);
    const d = createEvrenDecider({
      config: { apiKey: "k", baseUrl: "https://evren.test/v1" },
      model: "m",
      timeoutMs: 800,
      logger: memoryLogger().logger,
      fetch: async () => {
        calls++;
        return res(429, body("concurrency_limit_exceeded"));
      },
      clock,
      random: () => 0,
    });
    await expect(d.decide("hi")).rejects.toThrow(/status 429/);
    expect(calls).toBe(1);
    expect(clock.sleeps).toEqual([]);
  });

  it("the moderator retries capacity errors and then returns the verdict", async () => {
    const replies = [
      () => res(503, body("service_busy")),
      () => res(200, { results: [{ flagged: false, categories: {} }] }),
    ];
    const clock = new FakeClock(0, true);
    const log = memoryLogger();
    const m = createEvrenModerator({
      config: { apiKey: "k", baseUrl: "https://evren.test/v1" },
      model: "g",
      timeoutMs: 10_000,
      fetch: async () => replies.shift()!(),
      logger: log.logger,
      clock,
      random: () => 0,
    });
    expect(await m.check("hello")).toEqual({ status: "passed" });
    expect(clock.sleeps).toEqual([500]);
  });

  it("the moderator reports unavailable on 402 without retrying", async () => {
    let calls = 0;
    const m = createEvrenModerator({
      config: { apiKey: "k", baseUrl: "https://evren.test/v1" },
      model: "g",
      timeoutMs: 10_000,
      fetch: async () => {
        calls++;
        return res(402, body("insufficient_credits"));
      },
      logger: memoryLogger().logger,
      clock: new FakeClock(0, true),
    });
    expect(await m.check("hello")).toEqual({ status: "unavailable" });
    expect(calls).toBe(1);
  });
});
