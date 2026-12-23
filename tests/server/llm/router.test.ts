import { describe, expect, it, vi } from "vitest";
import {
  LlmCapacityExhaustedError,
  LlmSafetyBlockedError,
  LlmEmptyResponseError,
  LlmUnavailableError,
  LlmRateLimitedError,
  ProviderUnavailableError,
} from "../../../src/core/errors";
import type { LlmClient, LlmProgress, LlmResult, Logger } from "../../../src/core/ports";
import { FakeClock } from "../../../src/server/adapters/clock";
import { loadRouterConfig, type RouterConfig } from "../../../src/server/config";
import { CircuitBreaker } from "../../../src/server/llm/circuit-breaker";
import { createCostRecorder } from "../../../src/server/llm/cost-recorder";
import { LlmRouter, type RouterTimers } from "../../../src/server/llm/router";

const logger: Logger = { info() {}, warn() {}, error() {}, child: () => logger };
const config: RouterConfig = {
  firstTokenTimeoutMs: 5000,
  contentStartTimeoutMs: 0,
  minCharsPerSec: 40,
  slowCheckAfterMs: 3000,
  stallTimeoutMs: 60_000,
  evren: {
    firstTokenTimeoutMs: 5000,
    contentStartTimeoutMs: 0,
    minCharsPerSec: 40,
    slowCheckAfterMs: 3000,
    stallTimeoutMs: 60_000,
  },
  jobBudgetMs: 0,
  breakerCooldownMs: 60_000,
};
const defaults = loadRouterConfig({});
const req = { messages: [{ role: "user" as const, content: "hi" }] };
const ok = (content = "ok"): LlmResult => ({
  content,
  finishReason: "stop",
  usageDetail: { inputTokens: 10, outputTokens: 5 },
});

const flush = () => new Promise<void>((r) => setImmediate(r));

function makeTimers(clock: FakeClock): RouterTimers & { tick(ms: number): void } {
  interface T {
    id: number;
    at: number;
    every?: number;
    fn: () => void;
  }
  let timers: T[] = [];
  let next = 1;
  return {
    setTimeout(fn, ms) {
      timers.push({ id: next, at: clock.now() + ms, fn });
      return next++;
    },
    setInterval(fn, ms) {
      timers.push({ id: next, at: clock.now() + ms, every: ms, fn });
      return next++;
    },
    clearTimeout(h) {
      timers = timers.filter((t) => t.id !== h);
    },
    clearInterval(h) {
      timers = timers.filter((t) => t.id !== h);
    },
    tick(ms) {
      const end = clock.now() + ms;
      for (;;) {
        const due = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        clock.advance(Math.max(0, due.at - clock.now()));
        if (due.every) due.at += due.every;
        else timers = timers.filter((t) => t !== due);
        due.fn();
      }
      clock.advance(end - clock.now());
    },
  };
}

function hang(onStart?: (p: (x: LlmProgress) => void) => void): LlmClient {
  return {
    complete: (_r, o) =>
      new Promise<LlmResult>((_res, rej) => {
        o?.signal?.addEventListener("abort", () => rej(o.signal?.reason), { once: true });
        if (o?.onProgress) onStart?.(o.onProgress);
      }),
  };
}
const succeeding = (r: LlmResult = ok()): LlmClient => ({ complete: vi.fn(async () => r) });
const failing = (e: Error): LlmClient => ({ complete: vi.fn(async () => Promise.reject(e)) });

function controlled(): {
  client: LlmClient;
  calls: () => number;
  emit: (chars: number) => void;
  done: (r?: LlmResult) => void;
  aborted: () => boolean;
} {
  let prog: ((x: LlmProgress) => void) | undefined;
  let resolve: ((r: LlmResult) => void) | undefined;
  let signal: AbortSignal | undefined;
  let calls = 0;
  return {
    client: {
      complete: (_r, o) =>
        new Promise<LlmResult>((res, rej) => {
          calls++;
          prog = o?.onProgress;
          resolve = res;
          signal = o?.signal;
          o?.signal?.addEventListener("abort", () => rej(o.signal?.reason), { once: true });
        }),
    },
    calls: () => calls,
    emit: (chars) => prog?.({ contentChars: chars, reasoningChars: 0 }),
    done: (r = ok()) => resolve?.(r),
    aborted: () => signal?.aborted ?? false,
  };
}

function stream(
  timers: { tick(ms: number): void },
  c: ReturnType<typeof controlled>,
  rate: number,
  seconds: number,
  from = 0,
): number {
  let chars = from;
  for (let s = 0; s < seconds; s++) {
    timers.tick(1000);
    chars += rate;
    c.emit(chars);
  }
  return chars;
}

interface Shared {
  clock: FakeClock;
  timers: ReturnType<typeof makeTimers>;
  breaker: CircuitBreaker;
}

function shared(): Shared {
  const clock = new FakeClock(0);
  return { clock, timers: makeTimers(clock), breaker: new CircuitBreaker() };
}

function setup(
  providers: Array<{ id: "gemini" | "evren"; client: LlmClient }>,
  extra: { cfg?: RouterConfig; env?: Shared } = {},
) {
  const env = extra.env ?? shared();
  const cost = createCostRecorder();
  const router = new LlmRouter({
    providers: providers.map((p) => ({ ...p, model: `${p.id}-m` })),
    config: extra.cfg ?? config,
    clock: env.clock,
    cost,
    logger,
    timers: env.timers,
    breaker: env.breaker,
  });
  return { router, cost, timers: env.timers, clock: env.clock, breaker: env.breaker };
}

describe("LlmRouter", () => {
  it("returns the first provider's result", async () => {
    const { router, cost } = setup([
      { id: "gemini", client: succeeding() },
      { id: "evren", client: succeeding() },
    ]);
    const r = await router.complete(req);
    expect(r.provider).toBe("gemini");
    expect(r.model).toBe("gemini-m");
    const s = cost.snapshot();
    expect(s.usedFallback).toBe(false);
    expect(s.attempts).toHaveLength(1);
    expect(s.inputTok).toBe(10);
  });

  it("falls back on a retryable error", async () => {
    const { router, cost } = setup([
      { id: "gemini", client: failing(new LlmRateLimitedError()) },
      { id: "evren", client: succeeding() },
    ]);
    const r = await router.complete(req);
    expect(r.provider).toBe("evren");
    const s = cost.snapshot();
    expect(s.usedFallback).toBe(true);
    expect(s.attempts.map((a) => [a.provider, a.ok, a.reason, a.errorCode])).toEqual([
      ["gemini", false, "error", "LLM_RATE_LIMITED"],
      ["evren", true, undefined, undefined],
    ]);
  });

  it("falls back on first-token timeout and resets progress", async () => {
    const { router, timers, cost } = setup([
      { id: "gemini", client: hang() },
      { id: "evren", client: succeeding() },
    ]);
    const onProgress = vi.fn();
    const p = router.complete(req, { onProgress });
    timers.tick(5000);
    const r = await p;
    expect(r.provider).toBe("evren");
    expect(cost.snapshot().attempts[0]?.reason).toBe("first_token_timeout");
    expect(onProgress).toHaveBeenCalledWith({ contentChars: 0, reasoningChars: 0 });
  });

  it("falls back on slow throughput while another candidate remains", async () => {
    const { router, timers, cost } = setup([
      { id: "gemini", client: hang((p) => p({ contentChars: 40, reasoningChars: 0 })) },
      { id: "evren", client: succeeding() },
    ]);
    const p = router.complete(req);
    timers.tick(4000);
    const r = await p;
    expect(r.provider).toBe("evren");
    expect(cost.snapshot().attempts[0]?.reason).toBe("slow");
  });

  it("does not flag a fast provider and ignores slowness before slowCheckAfterMs", async () => {
    const g = controlled();
    const { router, timers } = setup([
      { id: "gemini", client: g.client },
      { id: "evren", client: succeeding() },
    ]);
    const p = router.complete(req);
    g.emit(4);
    timers.tick(2000);
    g.emit(4000);
    stream(timers, g, 400, 10, 4000);
    g.done();
    expect((await p).provider).toBe("gemini");
  });

  it("minCharsPerSec 0 disables the throughput check", async () => {
    const g = controlled();
    const { router, timers } = setup(
      [
        { id: "gemini", client: g.client },
        { id: "evren", client: succeeding() },
      ],
      { cfg: { ...config, minCharsPerSec: 0 } },
    );
    const p = router.complete(req);
    stream(timers, g, 1, 30);
    g.done();
    await expect(p).resolves.toMatchObject({ provider: "gemini" });
  });

  it("measures the speed from the first output, not from the request start", async () => {
    const g = controlled();
    const { router, timers } = setup(
      [
        { id: "gemini", client: g.client },
        { id: "evren", client: succeeding() },
      ],
      { cfg: { ...config, firstTokenTimeoutMs: 20_000, minCharsPerSec: 20, slowCheckAfterMs: 15_000 } },
    );
    const p = router.complete(req);
    timers.tick(18_000);

    stream(timers, g, 24, 40);
    expect(g.aborted()).toBe(false);
    g.done();
    await expect(p).resolves.toMatchObject({ provider: "gemini" });
  });

  it("uses a sliding window: a stream that slows down is caught", async () => {
    const g = controlled();
    const { router, timers, cost } = setup(
      [
        { id: "gemini", client: g.client },
        { id: "evren", client: succeeding() },
      ],
      { cfg: { ...config, minCharsPerSec: 8, slowCheckAfterMs: 15_000 } },
    );
    const p = router.complete(req);
    const fast = stream(timers, g, 100, 20);
    stream(timers, g, 2, 12, fast);
    const r = await p;
    expect(r.provider).toBe("evren");
    expect(cost.snapshot().attempts[0]).toMatchObject({ provider: "gemini", reason: "slow" });
  });

  it("the default config does not abort a 24 chars/s stream", async () => {
    const g = controlled();
    const { router, timers, cost } = setup(
      [
        { id: "gemini", client: g.client },
        { id: "evren", client: succeeding() },
      ],
      { cfg: defaults },
    );
    const p = router.complete(req);
    timers.tick(3000);
    stream(timers, g, 24, 120);
    expect(g.aborted()).toBe(false);
    g.done();
    await expect(p).resolves.toMatchObject({ provider: "gemini" });
    expect(cost.snapshot().usedFallback).toBe(false);
  });

  it("never aborts the last candidate for slowness", async () => {
    const e = controlled();
    const { router, timers, cost } = setup([
      { id: "gemini", client: failing(new LlmUnavailableError()) },
      { id: "evren", client: e.client },
    ]);
    const p = router.complete(req);
    await flush();
    expect(e.calls()).toBe(1);
    timers.tick(30_000);
    stream(timers, e, 1, 60);
    expect(e.aborted()).toBe(false);
    e.done();
    await expect(p).resolves.toMatchObject({ provider: "evren" });
    expect(cost.snapshot().attempts.map((a) => [a.provider, a.ok])).toEqual([
      ["gemini", false],
      ["evren", true],
    ]);
  });

  it("gemini 503 then evren at 7 chars/s completes with the default config", async () => {
    const gemini = failing(new LlmUnavailableError("Gemini is unavailable (HTTP 503)."));
    const e = controlled();
    const { router, timers, cost } = setup(
      [
        { id: "gemini", client: gemini },
        { id: "evren", client: e.client },
      ],
      { cfg: defaults },
    );
    const p = router.complete(req);
    await flush();
    timers.tick(25_000);
    stream(timers, e, 7, 180);
    e.done();
    await expect(p).resolves.toMatchObject({ provider: "evren" });
    expect(cost.snapshot().attempts).toMatchObject([
      { provider: "gemini", ok: false, reason: "error", errorCode: "LLM_UNAVAILABLE" },
      { provider: "evren", ok: true },
    ]);
  });

  it("aborts the last candidate when it stalls", async () => {
    const e = controlled();
    const { router, timers, cost } = setup([
      { id: "gemini", client: failing(new LlmRateLimitedError()) },
      { id: "evren", client: e.client },
    ]);
    const p = router.complete(req);
    await flush();
    stream(timers, e, 50, 5);
    const assertion = expect(p).rejects.toBeInstanceOf(LlmRateLimitedError);
    timers.tick(60_000);
    await assertion;
    expect(e.aborted()).toBe(true);
    expect(cost.snapshot().attempts.map((a) => a.reason)).toEqual(["error", "stall"]);
  });

  it("stallTimeoutMs 0 disables the stall timeout", async () => {
    const g = controlled();
    const { router, timers } = setup([{ id: "gemini", client: g.client }], {
      cfg: { ...config, stallTimeoutMs: 0 },
    });
    const p = router.complete(req);
    timers.tick(600_000);
    expect(g.aborted()).toBe(false);
    g.done();
    await expect(p).resolves.toBeDefined();
  });

  it("never falls back on safety blocks", async () => {
    const evren = succeeding();
    const { router } = setup([
      { id: "gemini", client: failing(new LlmSafetyBlockedError()) },
      { id: "evren", client: evren },
    ]);
    await expect(router.complete(req)).rejects.toBeInstanceOf(LlmSafetyBlockedError);
    expect(evren.complete).not.toHaveBeenCalled();
  });

  it.each(["daily_token_limit_exceeded", "insufficient_credits"])(
    "an explicit EVREN pick stops on an account capacity error (%s) without another model or Gemini",
    async (code) => {
      const second = succeeding();
      const { router } = setup([
        { id: "evren", client: failing(new LlmCapacityExhaustedError(code)) },
        { id: "evren", client: second },
      ]);
      const err = await router.complete(req).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(LlmCapacityExhaustedError);
      expect((err as LlmCapacityExhaustedError).providerCode).toBe(code);
      expect(second.complete).not.toHaveBeenCalled();
    },
  );

  it("a sticky EVREN model hit by an account capacity error skips the other EVREN models and tries Gemini", async () => {
    const gemini: LlmClient = {
      complete: vi.fn().mockRejectedValueOnce(new LlmRateLimitedError()).mockResolvedValue(ok("from gemini")),
    };
    const first: LlmClient = {
      complete: vi
        .fn()
        .mockResolvedValueOnce(ok("from evren"))
        .mockRejectedValue(new LlmCapacityExhaustedError("daily_token_limit_exceeded")),
    };
    const second = succeeding();
    const { router } = setup([
      { id: "gemini", client: gemini },
      { id: "evren", client: first },
      { id: "evren", client: second },
    ]);
    expect((await router.complete(req)).content).toBe("from evren");
    const r = await router.complete(req);
    expect(r.content).toBe("from gemini");
    expect(r.provider).toBe("gemini");
    expect(first.complete).toHaveBeenCalledTimes(2);
    expect(second.complete).not.toHaveBeenCalled();
    expect(gemini.complete).toHaveBeenCalledTimes(2);
  });

  it("a per-model model_capacity_exhausted on the first EVREN model falls through to the next one", async () => {
    const second = succeeding(ok("from model 2"));
    const { router } = setup([
      { id: "evren", client: failing(new LlmUnavailableError("busy", { code: "model_capacity_exhausted" })) },
      { id: "evren", client: second },
    ]);
    expect((await router.complete(req)).content).toBe("from model 2");
    expect(second.complete).toHaveBeenCalledTimes(1);
  });

  it("caller abort rethrows the caller reason without fallback", async () => {
    const evren = succeeding();
    const { router } = setup([
      { id: "gemini", client: hang() },
      { id: "evren", client: evren },
    ]);
    const ac = new AbortController();
    const p = router.complete(req, { signal: ac.signal });
    const reason = new Error("user cancelled");
    ac.abort(reason);
    await expect(p).rejects.toBe(reason);
    expect(evren.complete).not.toHaveBeenCalled();
  });

  it("is sticky to the provider that succeeded", async () => {
    const gemini = vi
      .fn<LlmClient["complete"]>()
      .mockRejectedValueOnce(new LlmUnavailableError())
      .mockResolvedValue(ok());
    const evren = succeeding();
    const { router } = setup([
      { id: "gemini", client: { complete: gemini } },
      { id: "evren", client: evren },
    ]);
    await router.complete(req);
    const second = await router.complete(req);
    expect(second.provider).toBe("evren");
    expect(gemini).toHaveBeenCalledTimes(1);
    expect(evren.complete).toHaveBeenCalledTimes(2);
  });

  it("throws ProviderUnavailableError when all providers are unavailable", async () => {
    const { router, cost } = setup([
      { id: "gemini", client: failing(new LlmUnavailableError()) },
      { id: "evren", client: failing(new LlmUnavailableError()) },
    ]);
    await expect(router.complete(req)).rejects.toBeInstanceOf(ProviderUnavailableError);
    expect(cost.snapshot().attempts).toHaveLength(2);
  });

  it("prefers the upstream root cause over a stall of the last candidate", async () => {
    const root = new LlmUnavailableError("Gemini is unavailable (HTTP 503).");
    const e = controlled();
    const { router, timers } = setup([
      { id: "gemini", client: failing(root) },
      { id: "evren", client: e.client },
    ]);
    const p = router.complete(req);
    await flush();
    const assertion = expect(p).rejects.toSatisfy(
      (err: unknown) => err instanceof ProviderUnavailableError && err.cause === root,
    );
    timers.tick(60_000);
    await assertion;
  });

  it("rethrows the last error for a mixed failure", async () => {
    const last = new LlmRateLimitedError();
    const { router } = setup([
      { id: "gemini", client: failing(new LlmUnavailableError()) },
      { id: "evren", client: failing(last) },
    ]);
    await expect(router.complete(req)).rejects.toBe(last);
  });
});

describe("LlmRouter costCr", () => {
  it("passes costCr from the result to the cost recorder", async () => {
    const { router, cost } = setup([{ id: "evren", client: succeeding({ ...ok(), costCr: 1.25 }) }]);
    const spy = vi.spyOn(cost, "recordLlm");
    await router.complete(req);
    expect(spy).toHaveBeenCalledWith(expect.objectContaining({ provider: "evren", costCr: 1.25 }));
  });

  it("omits costCr when the result has none", async () => {
    const { router, cost } = setup([{ id: "gemini", client: succeeding() }]);
    const spy = vi.spyOn(cost, "recordLlm");
    await router.complete(req);
    expect(spy.mock.calls[0]?.[0]).not.toHaveProperty("costCr");
  });
});

describe("LlmRouter circuit breaker", () => {
  const unavailable = () => new LlmUnavailableError("Gemini is unavailable (HTTP 503).");

  it("opens after 2 consecutive unavailable errors, skips for the cooldown, then probes again", async () => {
    const env = shared();
    const gemini = vi.fn<LlmClient["complete"]>().mockImplementation(async () => Promise.reject(unavailable()));
    const job = () =>
      setup(
        [
          { id: "gemini", client: { complete: gemini } },
          { id: "evren", client: succeeding() },
        ],
        { env },
      );

    await job().router.complete(req);
    await job().router.complete(req);
    expect(gemini).toHaveBeenCalledTimes(2);

    const third = job();
    await expect(third.router.complete(req)).resolves.toMatchObject({ provider: "evren" });
    expect(gemini).toHaveBeenCalledTimes(2);
    expect(third.cost.snapshot().attempts).toMatchObject([
      { provider: "gemini", ok: false, reason: "circuit_open", ms: 0 },
      { provider: "evren", ok: true },
    ]);

    env.clock.advance(59_999);
    await job().router.complete(req);
    expect(gemini).toHaveBeenCalledTimes(2);

    env.clock.advance(1);
    gemini.mockResolvedValueOnce(ok());
    await expect(job().router.complete(req)).resolves.toMatchObject({ provider: "gemini" });
    expect(gemini).toHaveBeenCalledTimes(3);
  });

  it("an empty-response error does not count toward the breaker", async () => {
    const env = shared();
    const key = CircuitBreaker.key("gemini", "gemini-m");
    const empty = {
      complete: vi
        .fn<LlmClient["complete"]>()
        .mockImplementation(async () => Promise.reject(new LlmEmptyResponseError("The Gemini response was empty."))),
    };
    for (let i = 0; i < 3; i++) {
      await setup(
        [
          { id: "gemini", client: empty },
          { id: "evren", client: succeeding() },
        ],
        { env },
      ).router.complete(req);
    }
    expect(env.breaker.isOpen(key, 0)).toBe(false);
  });

  it("a success resets the failure count", async () => {
    const env = shared();
    const gemini = vi
      .fn<LlmClient["complete"]>()
      .mockRejectedValueOnce(unavailable())
      .mockResolvedValueOnce(ok())
      .mockRejectedValueOnce(unavailable())
      .mockResolvedValue(ok());
    const job = () =>
      setup(
        [
          { id: "gemini", client: { complete: gemini } },
          { id: "evren", client: succeeding() },
        ],
        { env },
      );
    await job().router.complete(req);
    await job().router.complete(req);
    await job().router.complete(req);
    await expect(job().router.complete(req)).resolves.toMatchObject({ provider: "gemini" });
    expect(gemini).toHaveBeenCalledTimes(4);
  });

  it("does not count errors other than unavailability", async () => {
    const env = shared();
    const gemini = vi.fn<LlmClient["complete"]>().mockRejectedValue(new LlmRateLimitedError());
    const job = () =>
      setup(
        [
          { id: "gemini", client: { complete: gemini } },
          { id: "evren", client: succeeding() },
        ],
        { env },
      );
    for (let i = 0; i < 3; i++) await job().router.complete(req);
    expect(gemini).toHaveBeenCalledTimes(3);
  });

  it("never skips the last candidate", async () => {
    const env = shared();
    for (const id of ["gemini", "evren"]) {
      env.breaker.recordFailure(CircuitBreaker.key(id, `${id}-m`), 0, 60_000);
      env.breaker.recordFailure(CircuitBreaker.key(id, `${id}-m`), 0, 60_000);
    }
    const evren = succeeding();
    const gemini = succeeding();
    const { router, cost } = setup(
      [
        { id: "gemini", client: gemini },
        { id: "evren", client: evren },
      ],
      { env },
    );
    await expect(router.complete(req)).resolves.toMatchObject({ provider: "evren" });
    expect(gemini.complete).not.toHaveBeenCalled();
    expect(cost.snapshot().attempts.map((a) => a.reason)).toEqual(["circuit_open", undefined]);
  });

  it("breakerCooldownMs 0 turns the breaker off", async () => {
    const env = shared();
    const gemini = vi.fn<LlmClient["complete"]>().mockImplementation(async () => Promise.reject(unavailable()));
    for (let i = 0; i < 3; i++) {
      await setup(
        [
          { id: "gemini", client: { complete: gemini } },
          { id: "evren", client: succeeding() },
        ],
        { env, cfg: { ...config, breakerCooldownMs: 0 } },
      ).router.complete(req);
    }
    expect(gemini).toHaveBeenCalledTimes(3);
  });
});

describe("CircuitBreaker", () => {
  it("re-opens at once when the probe after the cooldown fails", () => {
    const b = new CircuitBreaker();
    const k = CircuitBreaker.key("gemini", "m");
    expect(b.recordFailure(k, 0, 1000)).toBe(false);
    expect(b.recordFailure(k, 0, 1000)).toBe(true);
    expect(b.isOpen(k, 999)).toBe(true);
    expect(b.isOpen(k, 1000)).toBe(false);
    expect(b.recordFailure(k, 1000, 1000)).toBe(true);
    expect(b.isOpen(k, 1500)).toBe(true);
    b.recordSuccess(k);
    expect(b.isOpen(k, 1500)).toBe(false);
  });
});
