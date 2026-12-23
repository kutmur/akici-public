import { describe, expect, it, vi } from "vitest";
import type { Logger } from "../../../src/core/ports";
import { NARRATION_MODES, type NarrationMode } from "../../../src/core/narration-mode";
import { FakeClock } from "../../../src/server/adapters/clock";
import type { IntentDecider, IntentDecision } from "../../../src/server/adapters/evren/decision";
import { createIntentRouter, createOffIntentRouter } from "../../../src/server/intent/router";

const logger: Logger = { info() {}, warn() {}, error() {}, child: () => logger };

function decider(fn: (signal?: AbortSignal) => Promise<IntentDecision>): IntentDecider {
  return { model: "clef", decide: (_p, s) => fn(s) };
}

const decision = (mode: NarrationMode, prob: number, costCr = 0.0004): IntentDecision => ({
  mode,
  prob,
  costCr,
  probabilities: { [mode]: prob },
});

function router(d: IntentDecider, over: { timeoutMs?: number; minConfidence?: number } = {}) {
  return createIntentRouter({
    decider: d,
    timeoutMs: over.timeoutMs ?? 4000,
    minConfidence: over.minConfidence ?? 0.35,
    logger,
    clock: new FakeClock(0),
  });
}

describe("intent router", () => {
  it("skips the paid decision when the caller already aborted", async () => {
    const fn = vi.fn(async () => decision("socratic", 0.9));
    const ac = new AbortController();
    ac.abort();
    const info = await router(decider(fn)).decide("x", ac.signal);
    expect(fn).not.toHaveBeenCalled();
    expect(info).toMatchObject({ mode: "educational", fallback: "error", costCr: 0 });
  });

  it("returns the decided mode with probability, model and cost", async () => {
    const info = await router(decider(async () => decision("socratic", 0.82))).decide("x");
    expect(info).toMatchObject({ mode: "socratic", prob: 0.82, model: "clef", costCr: 0.0004 });
    expect(info.fallback).toBeUndefined();
  });

  it("falls back to educational below the confidence floor and keeps the cost", async () => {
    const info = await router(decider(async () => decision("debate", 0.2))).decide("x");
    expect(info).toMatchObject({ mode: "educational", fallback: "low_confidence", costCr: 0.0004 });
  });

  it("accepts a probability exactly at the floor", async () => {
    const info = await router(decider(async () => decision("critical", 0.35))).decide("x");
    expect(info.mode).toBe("critical");
  });

  it("falls back to educational when the decision throws, never rejecting", async () => {
    const warn = vi.fn();
    const r = createIntentRouter({
      decider: decider(async () => {
        throw new Error("boom");
      }),
      timeoutMs: 4000,
      minConfidence: 0.35,
      logger: { ...logger, warn },
      clock: new FakeClock(0),
    });
    const info = await r.decide("x");
    expect(info).toMatchObject({ mode: "educational", fallback: "error", costCr: 0 });
    expect(warn).toHaveBeenCalledWith("intent.failed", expect.objectContaining({ reason: "error" }));
  });

  it("falls back to educational on timeout", async () => {
    const info = await router(
      decider(
        (signal) => new Promise((_, reject) => signal?.addEventListener("abort", () => reject(new Error("aborted")))),
      ),
      { timeoutMs: 20 },
    ).decide("x");
    expect(info).toMatchObject({ mode: "educational", fallback: "timeout" });
  });

  it("falls back when the caller aborts", async () => {
    const ctl = new AbortController();
    const p = router(
      decider(
        (signal) => new Promise((_, reject) => signal?.addEventListener("abort", () => reject(new Error("aborted")))),
      ),
    ).decide("x", ctl.signal);
    ctl.abort();
    expect((await p).mode).toBe("educational");
  });

  it("the off router always answers educational without a model call", async () => {
    expect(await createOffIntentRouter().decide("x")).toMatchObject({
      mode: "educational",
      fallback: "off",
      costCr: 0,
    });
  });

  it("knows exactly the eleven modes", () => {
    expect([...NARRATION_MODES]).toHaveLength(11);
  });
});
