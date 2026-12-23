import { describe, expect, it } from "vitest";
import { createCostRecorder } from "../../../src/server/llm/cost-recorder";
import { createPricingTable } from "../../../src/server/pricing/table";

const pricing = createPricingTable({
  llm: [
    { provider: "gemini", model: "m", currency: "USD", inputPer1M: 1, outputPer1M: 2, effectiveFrom: "2026-01-01" },
    { provider: "evren", model: "e", currency: "CR", inputPer1M: 10, outputPer1M: 10, effectiveFrom: "2026-01-01" },
  ],
  tts: [{ provider: "evren", model: "voxcpm2", currency: "CR", perMinute: 6, effectiveFrom: "2026-01-01" }],
});

describe("createCostRecorder", () => {
  it("sums usage, keeps last provider and returns copies", () => {
    const r = createCostRecorder();
    r.recordLlm({
      provider: "gemini",
      model: "m",
      usage: { inputTokens: 100, outputTokens: 10, cachedInputTokens: 20 },
    });
    r.recordLlm({ provider: "evren", model: "e", usage: { inputTokens: 50, outputTokens: 5, thoughtTokens: 3 } });
    r.recordLlm({ provider: "evren", model: "e" });
    r.recordTts({ provider: "evren", seconds: 30 });
    r.recordTts({ provider: "evren", seconds: 30 });
    r.markFallback();
    r.recordAttempt({ provider: "gemini", model: "m", ok: false, reason: "slow", ms: 1 });
    const s = r.snapshot();
    expect(s).toMatchObject({
      inputTok: 150,
      outputTok: 15,
      cachedTok: 20,
      thoughtTok: 3,
      llmProvider: "evren",
      llmModel: "e",
      ttsProvider: "evren",
      ttsSeconds: 60,
      usedFallback: true,
    });
    s.attempts.pop();
    expect(r.snapshot().attempts).toHaveLength(1);
  });

  it("finalize prices every entry", () => {
    const r = createCostRecorder();
    r.recordLlm({ provider: "gemini", model: "m", usage: { inputTokens: 1_000_000, outputTokens: 500_000 } });
    r.recordLlm({ provider: "evren", model: "e", usage: { inputTokens: 100_000, outputTokens: 0 } });
    r.recordTts({ provider: "evren", seconds: 60 });
    const f = r.finalize(pricing, new Date("2026-06-01T00:00:00Z"));
    expect(f.costUsd).toBeCloseTo(2);
    expect(f.costCr).toBeCloseTo(7);
  });
});

describe("createCostRecorder split costs", () => {
  const usd = createPricingTable({
    llm: [
      { provider: "gemini", model: "m", currency: "USD", inputPer1M: 1, outputPer1M: 2, effectiveFrom: "2026-01-01" },
    ],
    tts: [{ provider: "azure", model: "azure", currency: "USD", perMinute: 3, effectiveFrom: "2026-01-01" }],
  });
  const at = new Date("2026-06-01T00:00:00Z");

  it("fills llmCostUsd and ttsCostUsd and costUsd is their sum", () => {
    const r = createCostRecorder();
    r.recordLlm({ provider: "gemini", model: "m", usage: { inputTokens: 1_000_000, outputTokens: 500_000 } });
    r.recordTts({ provider: "azure", seconds: 30 });
    r.recordTts({ provider: "azure", seconds: 30 });
    const f = r.finalize(usd, at);
    expect(f.llmCostUsd).toBeCloseTo(2, 12);
    expect(f.ttsCostUsd).toBeCloseTo(3, 12);
    expect(f.costUsd).toBeCloseTo(f.llmCostUsd! + f.ttsCostUsd!, 12);
    expect(f.costCr).toBe(0);
  });

  it("reports zero parts for an empty recorder", () => {
    const f = createCostRecorder().finalize(usd, at);
    expect(f).toMatchObject({ llmCostUsd: 0, ttsCostUsd: 0, costUsd: 0 });
  });

  it("keeps CR entries out of the USD parts", () => {
    const r = createCostRecorder();
    r.recordLlm({ provider: "evren", model: "e", usage: { inputTokens: 100_000, outputTokens: 0 } });
    r.recordTts({ provider: "evren", seconds: 60 });
    const f = r.finalize(pricing, at);
    expect(f.llmCostUsd).toBe(0);
    expect(f.ttsCostUsd).toBe(0);
    expect(f.costUsd).toBe(0);
    expect(f.costCr).toBeCloseTo(7);
  });
});

describe("createCostRecorder TTS quota weight", () => {
  const peaky = createPricingTable({
    llm: [],
    tts: [
      {
        provider: "evren",
        model: "voxcpm2",
        currency: "CR",
        perMinute: 6,
        peak: { multiplier: 2, timezone: "Europe/Istanbul", days: [1, 2, 3, 4, 5], start: "09:00", end: "18:00" },
        effectiveFrom: "2026-01-01",
      },
    ],
  });

  const peakAt = new Date("2026-06-01T07:00:00Z");
  const offPeakAt = new Date("2026-06-07T07:00:00Z");

  it("a provider weight of 2 doubles the off-peak TTS cost", () => {
    const r = createCostRecorder();
    r.recordTts({ provider: "evren", seconds: 60, quotaWeight: 2 });
    expect(r.finalize(peaky, offPeakAt).costCr).toBeCloseTo(12);
  });

  it("the provider weight wins over the peak window", () => {
    const r = createCostRecorder();
    r.recordTts({ provider: "evren", seconds: 60, quotaWeight: 1 });
    expect(r.finalize(peaky, peakAt).costCr).toBeCloseTo(6);
  });

  it("falls back to the peak window when no weight was reported", () => {
    const r = createCostRecorder();
    r.recordTts({ provider: "evren", seconds: 60 });
    expect(r.finalize(peaky, peakAt).costCr).toBeCloseTo(12);
    expect(r.finalize(peaky, offPeakAt).costCr).toBeCloseTo(6);
  });

  it("uses the provider costCr exactly instead of the token price", () => {
    const r = createCostRecorder();
    r.recordLlm({ provider: "evren", model: "e", usage: { inputTokens: 100_000, outputTokens: 0 }, costCr: 2.5 });
    const f = r.finalize(pricing, new Date("2026-06-01T00:00:00Z"));
    expect(f.costCr).toBe(2.5);
  });

  it("falls back to the token price when costCr is absent", () => {
    const r = createCostRecorder();
    r.recordLlm({ provider: "evren", model: "e", usage: { inputTokens: 100_000, outputTokens: 0 } });
    const f = r.finalize(pricing, new Date("2026-06-01T00:00:00Z"));
    expect(f.costCr).toBeCloseTo(1);
  });

  it("mixes Gemini USD, EVREN costCr, EVREN token price and TTS", () => {
    const r = createCostRecorder();
    const at = new Date("2026-06-01T00:00:00Z");
    r.recordLlm({ provider: "gemini", model: "m", usage: { inputTokens: 1_000_000, outputTokens: 500_000 } });
    r.recordLlm({ provider: "evren", model: "e", usage: { inputTokens: 100_000, outputTokens: 0 }, costCr: 3 });
    r.recordLlm({ provider: "evren", model: "e", usage: { inputTokens: 100_000, outputTokens: 0 } });
    r.recordTts({ provider: "evren", seconds: 60 });
    const f = r.finalize(pricing, at);
    expect(f.costUsd).toBeCloseTo(2);
    expect(f.costCr).toBeCloseTo(3 + 1 + 6);
  });

  it("charges a failed EVREN attempt's reported credits alongside the successful one", () => {
    const r = createCostRecorder();
    r.recordLlm({ provider: "evren", model: "e", usage: { inputTokens: 10, outputTokens: 10 }, costCr: 0.5 });
    r.recordLlm({ provider: "evren", model: "e", usage: { inputTokens: 10, outputTokens: 10 }, costCr: 0.25 });
    const final = r.finalize(pricing, new Date("2026-06-01"));
    expect(final.costCr).toBeCloseTo(0.75, 10);
    expect(final.inputTok).toBe(20);
  });
});
