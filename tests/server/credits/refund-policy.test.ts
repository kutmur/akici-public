import { describe, expect, it } from "vitest";
import type { JobCost } from "../../../src/core/ports";
import { hasProviderSpend, keepsCreditOnFailure } from "../../../src/server/refund-policy";

const intent = { mode: "educational" as const, prob: 0.9, model: "m", ms: 1, costCr: 3 };
const base: JobCost = {
  usedFallback: false,
  inputTok: 0,
  outputTok: 0,
  cachedTok: 0,
  thoughtTok: 0,
  costUsd: 0,
  costCr: 0,
  ttsSeconds: 0,
  attempts: [],
};

describe("hasProviderSpend", () => {
  it("does not count intent router credits as provider spend", () => {
    expect(hasProviderSpend({ ...base, costCr: 3, intent })).toBe(false);
  });
  it("counts provider credits beyond the intent charge", () => {
    expect(hasProviderSpend({ ...base, costCr: 5, intent })).toBe(true);
  });
  it("counts tokens, llm usd and tts seconds", () => {
    expect(hasProviderSpend({ ...base, intent, inputTok: 1 })).toBe(true);
    expect(hasProviderSpend({ ...base, intent, llmCostUsd: 0.001 })).toBe(true);
    expect(hasProviderSpend({ ...base, intent, ttsSeconds: 2 })).toBe(true);
  });
  it("refunds a cancelled job with only intent cost", () => {
    const job = { status: "failed" as const, error: { stage: "llm" as const, code: "cancelled", message: "x" } };
    expect(keepsCreditOnFailure({ ...job, cost: { ...base, costCr: 3, intent } })).toBe(false);
  });
});
