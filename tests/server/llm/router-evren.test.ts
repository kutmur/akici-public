import { describe, expect, it, vi } from "vitest";
import { LlmUnavailableError, ProviderUnavailableError } from "../../../src/core/errors";
import type { LlmClient, LlmProgress, LlmResult, Logger } from "../../../src/core/ports";
import { FakeClock } from "../../../src/server/adapters/clock";
import { loadRouterConfig, type RouterConfig } from "../../../src/server/config";
import { CircuitBreaker } from "../../../src/server/llm/circuit-breaker";
import { createCostRecorder } from "../../../src/server/llm/cost-recorder";
import { LlmRouter, type RouterTimers } from "../../../src/server/llm/router";

const req = { messages: [{ role: "user" as const, content: "hi" }] };
const ok = (): LlmResult => ({ content: "ok", finishReason: "stop", usageDetail: { inputTokens: 1, outputTokens: 1 } });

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

interface Ctl {
  client: LlmClient;
  calls: () => number;
  progress: (content: number, reasoning?: number) => void;
  finish: () => void;
  usage: (u: { costCr?: number }) => void;
}

function controlled(): Ctl {
  let prog: ((p: LlmProgress) => void) | undefined;
  let done: ((r: LlmResult) => void) | undefined;
  let failedUsage:
    ((u: { usage?: { inputTokens: number; outputTokens: number }; costCr?: number }) => void) | undefined;
  let calls = 0;
  return {
    client: {
      complete: (_r, o) =>
        new Promise<LlmResult>((res, rej) => {
          calls++;
          prog = o?.onProgress;
          failedUsage = o?.onFailedUsage;
          done = res;
          o?.signal?.addEventListener("abort", () => rej(o.signal?.reason), { once: true });
        }),
    },
    calls: () => calls,
    progress: (content, reasoning = 0) => prog?.({ contentChars: content, reasoningChars: reasoning }),
    finish: () => done?.(ok()),
    usage: (u) => failedUsage?.({ usage: { inputTokens: 5, outputTokens: 7 }, ...u }),
  };
}

const geminiTuned: RouterConfig = {
  ...loadRouterConfig({}),
  firstTokenTimeoutMs: 20_000,
  slowCheckAfterMs: 15_000,
  minCharsPerSec: 8,
  stallTimeoutMs: 120_000,
};

function build(
  models: Array<{ id: "gemini" | "evren"; model: string; ctl: Ctl }>,
  cfg: Partial<RouterConfig> = {},
  warn: Logger["warn"] = () => {},
) {
  const clock = new FakeClock(0);
  const timers = makeTimers(clock);
  const cost = createCostRecorder();
  const logger: Logger = { info() {}, warn, error() {}, child: () => logger };
  const router = new LlmRouter({
    providers: models.map((m) => ({ id: m.id, model: m.model, client: m.ctl.client })),
    config: { ...geminiTuned, ...cfg },
    clock,
    cost,
    logger,
    timers,
    breaker: new CircuitBreaker(),
  });
  return { router, timers, cost };
}

const settle = () => new Promise<void>((r) => setImmediate(r));

describe("per-provider thresholds", () => {
  it("defaults keep Gemini values and relax EVREN", () => {
    const c = loadRouterConfig({});
    expect([c.firstTokenTimeoutMs, c.slowCheckAfterMs, c.minCharsPerSec, c.stallTimeoutMs]).toEqual([
      60000, 15000, 8, 120000,
    ]);
    expect(c.evren).toEqual({
      firstTokenTimeoutMs: 120000,
      contentStartTimeoutMs: 240000,
      minCharsPerSec: 0,
      slowCheckAfterMs: 15000,
      stallTimeoutMs: 180000,
    });
    expect(c.jobBudgetMs).toBe(900000);
  });

  it("reads the EVREN and budget env vars", () => {
    const c = loadRouterConfig({
      LLM_EVREN_FIRST_TOKEN_TIMEOUT_MS: "1000",
      LLM_EVREN_STALL_TIMEOUT_MS: "0",
      LLM_EVREN_MIN_CHARS_PER_SEC: "3",
      LLM_EVREN_SLOW_CHECK_AFTER_MS: "500",
      LLM_JOB_BUDGET_MS: "0",
    });
    expect(c.evren).toEqual({
      firstTokenTimeoutMs: 1000,
      contentStartTimeoutMs: 240000,
      minCharsPerSec: 3,
      slowCheckAfterMs: 500,
      stallTimeoutMs: 0,
    });
    expect(c.jobBudgetMs).toBe(0);
    expect(() => loadRouterConfig({ LLM_JOB_BUDGET_MS: "x" })).toThrow(/LLM_JOB_BUDGET_MS/);
  });

  it("does not kill a slow EVREN model that Gemini thresholds would have killed", async () => {
    const a = controlled();
    const b = controlled();
    const { router, timers } = build([
      { id: "evren", model: "a", ctl: a },
      { id: "evren", model: "b", ctl: b },
    ]);
    const p = router.complete(req);
    timers.tick(100_000);
    a.progress(0, 10);
    for (let s = 0; s < 60; s++) {
      timers.tick(1000);
      a.progress(0, 10 + s);
    }
    expect(b.calls()).toBe(0);
    a.finish();
    expect((await p).model).toBe("a");
  });

  it("applies the Gemini values to a Gemini provider", async () => {
    const g = controlled();
    const e = controlled();
    const { router, timers, cost } = build([
      { id: "gemini", model: "g", ctl: g },
      { id: "evren", model: "e", ctl: e },
    ]);
    const p = router.complete(req);
    timers.tick(20_000);
    await settle();
    expect(e.calls()).toBe(1);
    e.finish();
    await p;
    expect(cost.snapshot().attempts[0]?.reason).toBe("first_token_timeout");
  });

  it("counts reasoning deltas as progress for the EVREN stall timer", async () => {
    const a = controlled();
    const b = controlled();
    const { router, timers } = build([
      { id: "evren", model: "a", ctl: a },
      { id: "evren", model: "b", ctl: b },
    ]);
    const p = router.complete(req);
    a.progress(0, 1);
    for (let i = 2; i < 8; i++) {
      timers.tick(100_000);
      a.progress(0, i);
    }
    expect(b.calls()).toBe(0);
    timers.tick(180_000);
    await settle();
    expect(b.calls()).toBe(1);
    b.finish();
    expect((await p).model).toBe("b");
  });

  it("chain of three: silent non-last EVREN models fail over after the first-token timeout", async () => {
    const [a, b, c] = [controlled(), controlled(), controlled()];
    const { router, timers, cost } = build([
      { id: "evren", model: "a", ctl: a },
      { id: "evren", model: "b", ctl: b },
      { id: "evren", model: "c", ctl: c },
    ]);
    const p = router.complete(req);
    timers.tick(119_000);
    expect(b.calls()).toBe(0);
    timers.tick(1000);
    await settle();
    expect(b.calls()).toBe(1);
    timers.tick(120_000);
    await settle();
    expect(c.calls()).toBe(1);
    timers.tick(170_000);
    c.progress(10);
    timers.tick(1000);
    c.finish();
    expect((await p).model).toBe("c");
    expect(cost.snapshot().attempts.map((x) => x.reason)).toEqual([
      "first_token_timeout",
      "first_token_timeout",
      undefined,
    ]);
  });

  it("the last EVREN model has no first-token timeout but still stalls", async () => {
    const a = controlled();
    const { router, timers, cost } = build([{ id: "evren", model: "a", ctl: a }]);
    const p = router.complete(req).catch((e: unknown) => e);
    timers.tick(179_000);
    await settle();
    expect(cost.snapshot().attempts).toHaveLength(0);
    timers.tick(1000);
    const err = await p;
    expect(err).toBeInstanceOf(LlmUnavailableError);
    expect(cost.snapshot().attempts[0]?.reason).toBe("stall");
  });
});

describe("job LLM budget", () => {
  it("aborts the running attempt and stops the chain with a typed error", async () => {
    const [a, b, c] = [controlled(), controlled(), controlled()];
    const { router, timers, cost } = build(
      [
        { id: "evren", model: "a", ctl: a },
        { id: "evren", model: "b", ctl: b },
        { id: "evren", model: "c", ctl: c },
      ],
      { jobBudgetMs: 300_000 },
    );
    const p = router.complete(req).catch((e: unknown) => e);
    timers.tick(120_000);
    await settle();
    timers.tick(120_000);
    await settle();
    expect(c.calls()).toBe(1);
    c.progress(5);
    timers.tick(60_000);
    const err = await p;
    expect(err).toBeInstanceOf(ProviderUnavailableError);
    expect((err as ProviderUnavailableError).code).toBe("PROVIDER_UNAVAILABLE");
    expect(cost.snapshot().attempts.map((x) => x.reason)).toEqual([
      "first_token_timeout",
      "first_token_timeout",
      "budget",
    ]);
  });

  it("does not start another candidate once the budget is spent", async () => {
    const [a, b] = [controlled(), controlled()];
    const { router, timers } = build(
      [
        { id: "evren", model: "a", ctl: a },
        { id: "evren", model: "b", ctl: b },
      ],
      { jobBudgetMs: 100_000 },
    );
    const p = router.complete(req).catch((e: unknown) => e);
    timers.tick(100_000);
    expect(await p).toBeInstanceOf(ProviderUnavailableError);
    expect(b.calls()).toBe(0);
  });

  it("spans several complete() calls of the same router and 0 disables it", async () => {
    const a = controlled();
    const first = build([{ id: "evren", model: "a", ctl: a }], { jobBudgetMs: 50_000 });
    const p1 = first.router.complete(req);
    first.timers.tick(40_000);
    a.finish();
    await p1;
    const b = controlled();
    const second = first.router.complete(req).catch((e: unknown) => e);
    first.timers.tick(10_000);
    expect(b.calls()).toBe(0);
    expect(await second).toBeInstanceOf(ProviderUnavailableError);

    const c = controlled();
    const off = build([{ id: "evren", model: "c", ctl: c }], { jobBudgetMs: 0 });
    const p3 = off.router.complete(req);
    off.timers.tick(170_000);
    c.progress(1);
    off.timers.tick(10_000);
    c.finish();
    expect((await p3).model).toBe("c");
  });
});

describe("failed EVREN attempt cost", () => {
  it("records reported CR from a failed attempt in the job cost", async () => {
    const a = controlled();
    const b = controlled();
    const { router, timers, cost } = build([
      { id: "evren", model: "a", ctl: a },
      { id: "evren", model: "b", ctl: b },
    ]);
    const p = router.complete(req);
    a.progress(10);
    a.usage({ costCr: 0.25 });
    timers.tick(180_000);
    await settle();
    b.finish();
    await p;
    const snap = cost.snapshot();
    expect(snap.inputTok).toBe(5 + 1);
    expect(snap.attempts[0]?.reason).toBe("stall");
  });

  it("logs llm.attempt_cost_unknown when an aborted EVREN attempt had streamed without usage", async () => {
    const warn = vi.fn();
    const a = controlled();
    const b = controlled();
    const { router, timers } = build(
      [
        { id: "evren", model: "a", ctl: a },
        { id: "evren", model: "b", ctl: b },
      ],
      {},
      warn,
    );
    const p = router.complete(req);
    a.progress(10);
    timers.tick(180_000);
    await settle();
    b.finish();
    await p;
    expect(warn).toHaveBeenCalledWith(
      "llm.attempt_cost_unknown",
      expect.objectContaining({ provider: "evren", model: "a", reason: "stall" }),
    );
  });

  it("does not log cost unknown when usage was reported or nothing was streamed", async () => {
    const warn = vi.fn();
    const a = controlled();
    const b = controlled();
    const { router, timers } = build(
      [
        { id: "evren", model: "a", ctl: a },
        { id: "evren", model: "b", ctl: b },
      ],
      {},
      warn,
    );
    const p = router.complete(req);
    a.progress(10);
    a.usage({});
    timers.tick(180_000);
    await settle();
    b.finish();
    await p;
    expect(warn.mock.calls.filter((c) => c[0] === "llm.attempt_cost_unknown")).toHaveLength(0);
  });
});

describe("thought progress", () => {
  it("counts thoughts as first output so a long think does not trigger first_token_timeout", async () => {
    const a = controlled();
    const b = controlled();
    const { router, timers } = build([
      { id: "gemini", model: "g", ctl: a },
      { id: "evren", model: "e", ctl: b },
    ]);
    const p = router.complete(req);
    timers.tick(15_000);
    a.progress(0, 120);
    timers.tick(30_000);
    a.progress(0, 400);
    timers.tick(10_000);
    await settle();
    expect(b.calls()).toBe(0);
    a.progress(500, 400);
    a.finish();
    const r = await p;
    expect(r.provider).toBe("gemini");
  });

  it("starts the slow check at the first answer text, not at the first thought", async () => {
    const a = controlled();
    const b = controlled();
    const { router, timers } = build([
      { id: "gemini", model: "g", ctl: a },
      { id: "evren", model: "e", ctl: b },
    ]);
    const p = router.complete(req);
    a.progress(0, 10);
    timers.tick(40_000);
    a.progress(0, 20);
    timers.tick(1000);
    await settle();
    expect(b.calls()).toBe(0);
    a.progress(1, 20);
    a.finish();
    expect((await p).provider).toBe("gemini");
  });

  it("still fails over when thoughts never lead to output within the first-token limit", async () => {
    const a = controlled();
    const b = controlled();
    const { router, timers } = build(
      [
        { id: "gemini", model: "g", ctl: a },
        { id: "evren", model: "e", ctl: b },
      ],
      { stallTimeoutMs: 20_000 },
    );
    const p = router.complete(req);
    a.progress(0, 5);
    timers.tick(21_000);
    await settle();
    expect(b.calls()).toBe(1);
    b.finish();
    expect((await p).provider).toBe("evren");
  });
});

describe("content start deadline", () => {
  const chain = (cfg: Partial<RouterConfig> = {}) => {
    const a = controlled();
    const b = controlled();
    const built = build(
      [
        { id: "gemini", model: "g", ctl: a },
        { id: "evren", model: "e", ctl: b },
      ],
      { contentStartTimeoutMs: 30_000, stallTimeoutMs: 0, ...cfg },
    );
    return { a, b, ...built };
  };

  it("defaults to 90 s for Gemini and reads the env vars", () => {
    expect(loadRouterConfig({}).contentStartTimeoutMs).toBe(90000);
    const c = loadRouterConfig({ LLM_CONTENT_START_TIMEOUT_MS: "5", LLM_EVREN_CONTENT_START_TIMEOUT_MS: "0" });
    expect([c.contentStartTimeoutMs, c.evren.contentStartTimeoutMs]).toEqual([5, 0]);
  });

  it("fails over when the model only thinks and never starts the answer", async () => {
    const { a, b, router, timers, cost } = chain();
    const p = router.complete(req);
    for (let i = 1; i <= 25; i++) {
      a.progress(0, i * 100);
      timers.tick(1000);
    }
    await settle();
    expect(b.calls()).toBe(0);
    for (let i = 26; i <= 32; i++) {
      a.progress(0, i * 100);
      timers.tick(1000);
    }
    await settle();
    expect(b.calls()).toBe(1);
    b.finish();
    expect((await p).provider).toBe("evren");
    expect(cost.snapshot().attempts[0]?.reason).toBe("content_start_timeout");
  });

  it("lets a long think succeed once answer text arrives before the deadline", async () => {
    const { a, b, router, timers } = chain();
    const p = router.complete(req);
    a.progress(0, 500);
    timers.tick(25_000);
    for (let i = 1; i <= 60; i++) {
      a.progress(i * 100, 500);
      timers.tick(1000);
    }
    await settle();
    expect(b.calls()).toBe(0);
    a.progress(900, 500);
    a.finish();
    expect((await p).provider).toBe("gemini");
  });

  it("does not apply to the last provider in the chain", async () => {
    const a = controlled();
    const { router, timers } = build([{ id: "gemini", model: "g", ctl: a }], {
      contentStartTimeoutMs: 30_000,
      stallTimeoutMs: 0,
    });
    const p = router.complete(req);
    a.progress(0, 5);
    timers.tick(120_000);
    await settle();
    a.progress(5, 5);
    a.finish();
    expect((await p).provider).toBe("gemini");
  });

  it("still fires the stall check on a hung stream", async () => {
    const { a, b, router, timers, cost } = chain({ contentStartTimeoutMs: 0, stallTimeoutMs: 20_000 });
    const p = router.complete(req);
    a.progress(0, 5);
    timers.tick(21_000);
    await settle();
    expect(b.calls()).toBe(1);
    b.finish();
    await p;
    expect(cost.snapshot().attempts[0]?.reason).toBe("stall");
  });

  it("measures the slow check from the first content, not from attempt start", async () => {
    const { a, b, router, timers } = chain({ contentStartTimeoutMs: 60_000, slowCheckAfterMs: 15_000 });
    const p = router.complete(req);
    a.progress(0, 5);
    timers.tick(40_000);
    a.progress(1, 5);
    timers.tick(10_000);
    await settle();
    expect(b.calls()).toBe(0);
    a.progress(2000, 5);
    a.finish();
    expect((await p).provider).toBe("gemini");
  });
});
