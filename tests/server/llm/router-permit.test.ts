import { describe, expect, it, vi } from "vitest";
import { ProviderUnavailableError } from "../../../src/core/errors";
import type { LlmClient, LlmCompleteOptions, LlmResult, Logger } from "../../../src/core/ports";
import { FakeClock } from "../../../src/server/adapters/clock";
import type { RouterConfig } from "../../../src/server/config";
import { CircuitBreaker } from "../../../src/server/llm/circuit-breaker";
import { createCostRecorder } from "../../../src/server/llm/cost-recorder";
import { LlmRouter, type RouterTimers } from "../../../src/server/llm/router";

const logger: Logger = { info() {}, warn() {}, error() {}, child: () => logger };
const timeouts = {
  firstTokenTimeoutMs: 5000,
  contentStartTimeoutMs: 10_000,
  minCharsPerSec: 0,
  slowCheckAfterMs: 3000,
  stallTimeoutMs: 20_000,
};
const config = (jobBudgetMs = 0): RouterConfig => ({
  ...timeouts,
  evren: { ...timeouts },
  jobBudgetMs,
  breakerCooldownMs: 60_000,
});
const req = { messages: [{ role: "user" as const, content: "hi" }] };
const ok = (content: string): LlmResult => ({
  content,
  finishReason: "stop",
  usageDetail: { inputTokens: 1, outputTokens: 1 },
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

function permitClient() {
  let opts: LlmCompleteOptions | undefined;
  let resolve: ((r: LlmResult) => void) | undefined;
  const client: LlmClient = {
    complete: (_r, o) =>
      new Promise<LlmResult>((res, rej) => {
        opts = o;
        resolve = res;
        o?.signal?.addEventListener("abort", () => rej(o.signal?.reason), { once: true });
        o?.onPermitWait?.();
      }),
  };
  return {
    client,
    start: () => opts?.onStart?.(),
    emit: (chars: number) => opts?.onProgress?.({ contentChars: chars, reasoningChars: 0 }),
    done: (content: string) => resolve?.(ok(content)),
  };
}

function setup(jobBudgetMs = 0) {
  const clock = new FakeClock(0);
  const timers = makeTimers(clock);
  const evren = permitClient();
  const backup: LlmClient = { complete: vi.fn(async () => ok("backup")) };
  const router = new LlmRouter({
    providers: [
      { id: "evren", model: "evren-a", client: evren.client },
      { id: "evren", model: "evren-b", client: backup },
    ],
    config: config(jobBudgetMs),
    clock,
    cost: createCostRecorder(),
    logger,
    timers,
    breaker: new CircuitBreaker(),
  });
  return { router, timers, evren, backup };
}

describe("LlmRouter with an EVREN permit wait", () => {
  it("does not time out a chat call that waits for a permit longer than the first-token and stall limits", async () => {
    const s = setup();
    const result = s.router.complete(req);
    await flush();
    s.timers.tick(120_000);
    await flush();
    expect(s.backup.complete).not.toHaveBeenCalled();
    s.evren.start();
    s.timers.tick(1000);
    s.evren.emit(50);
    s.evren.done("first");
    await expect(result).resolves.toMatchObject({ content: "first" });
    expect(s.backup.complete).not.toHaveBeenCalled();
  });

  it("re-arms the first-token timer when the permit is granted", async () => {
    const s = setup();
    const result = s.router.complete(req);
    await flush();
    s.timers.tick(60_000);
    s.evren.start();
    s.timers.tick(4000);
    await flush();
    expect(s.backup.complete).not.toHaveBeenCalled();
    s.timers.tick(1500);
    await expect(result).resolves.toMatchObject({ content: "backup" });
  });

  it("measures the stall from the grant, not from the call", async () => {
    const s = setup();
    const result = s.router.complete(req);
    await flush();
    s.timers.tick(30_000);
    s.evren.start();
    s.timers.tick(1000);
    s.evren.emit(10);
    s.timers.tick(15_000);
    await flush();
    expect(s.backup.complete).not.toHaveBeenCalled();
    s.evren.emit(20);
    s.evren.done("streamed");
    await expect(result).resolves.toMatchObject({ content: "streamed" });
  });

  it("keeps counting the job budget while the call waits for a permit", async () => {
    const s = setup(30_000);
    const result = s.router.complete(req);
    const settled = result.catch((e: unknown) => e);
    await flush();
    s.timers.tick(31_000);
    expect(await settled).toBeInstanceOf(ProviderUnavailableError);
  });
});
