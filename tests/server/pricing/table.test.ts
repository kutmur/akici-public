import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_EVREN_MODELS, loadGeminiConfig, loadLimitsConfig } from "../../../src/server/config";
import { createPricingTable, isPeak, loadPricingTable, type PeakWindow } from "../../../src/server/pricing/table";

const entry = (effectiveFrom: string, inputPer1M: number) => ({
  provider: "gemini" as const,
  model: "m",
  currency: "USD" as const,
  inputPer1M,
  outputPer1M: 4,
  cachedInputPer1M: 0.5,
  effectiveFrom,
});

describe("pricing table", () => {
  it("selects by effectiveFrom using the Istanbul day", () => {
    const t = createPricingTable({ llm: [entry("2026-12-01", 2), entry("2026-01-01", 1)], tts: [] });
    const u = { inputTokens: 1_000_000, outputTokens: 0 };
    expect(t.llmCost("gemini", "m", u, new Date("2026-06-01T00:00:00Z")).usd).toBe(1);

    expect(t.llmCost("gemini", "m", u, new Date("2026-11-30T21:00:00Z")).usd).toBe(2);
    expect(t.llmCost("gemini", "m", u, new Date("2026-11-30T20:59:00Z")).usd).toBe(1);
    expect(t.llmCost("gemini", "m", u, new Date("2025-01-01T00:00:00Z")).usd).toBe(0);
  });

  it("bills cached input and thought tokens", () => {
    const t = createPricingTable({ llm: [entry("2026-01-01", 1)], tts: [] });
    const c = t.llmCost(
      "gemini",
      "m",
      { inputTokens: 1_000_000, cachedInputTokens: 400_000, outputTokens: 100_000, thoughtTokens: 150_000 },
      new Date("2026-06-01"),
    );
    expect(c.usd).toBeCloseTo(0.6 + 0.2 + 1);
    expect(c.cr).toBe(0);
  });

  it("returns 0 and warns once for unknown models", () => {
    const warn = vi.fn();
    const t = createPricingTable({ llm: [], tts: [] }, { info() {}, warn, error() {}, child: () => t as never });
    const u = { inputTokens: 5, outputTokens: 5 };
    expect(t.llmCost("gemini", "x", u, new Date())).toEqual({ usd: 0, cr: 0 });
    t.llmCost("gemini", "x", u, new Date());
    expect(t.ttsCost("azure", "x", 10, new Date())).toEqual({ usd: 0, cr: 0 });
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it("prices TTS per minute and routes CR entries", () => {
    const t = createPricingTable({
      llm: [],
      tts: [{ provider: "evren", model: "v", currency: "CR", perMinute: 3, effectiveFrom: "2026-01-01" }],
    });
    expect(t.ttsCost("evren", "v", 30, new Date("2026-06-01"))).toEqual({ usd: 0, cr: 1.5 });
  });

  it("loads and validates config/pricing.json", () => {
    const t = loadPricingTable("config/pricing.json");
    const c = t.llmCost(
      "gemini",
      "gemini-2.5-flash-lite",
      { inputTokens: 1_000_000, outputTokens: 0 },
      new Date("2026-12-06"),
    );
    expect(c.usd).toBeCloseTo(0.1);
  });

  it("rejects malformed files", () => {
    expect(() => loadPricingTable("package.json")).toThrow();
    expect(JSON.parse(readFileSync("config/pricing.json", "utf8")).llm.length).toBeGreaterThan(0);
  });
});

describe("pricing table lookups", () => {
  const t = createPricingTable({
    llm: [entry("2026-01-01", 1)],
    tts: [{ provider: "azure", model: "azure", currency: "USD", perMinute: 1, effectiveFrom: "2026-01-01" }],
  });
  it("hasLlmPrice matches provider and model exactly", () => {
    expect(t.hasLlmPrice("gemini", "m")).toBe(true);
    expect(t.hasLlmPrice("gemini", "other")).toBe(false);
    expect(t.hasLlmPrice("evren", "m")).toBe(false);
  });
  it("hasTtsPrice matches provider and model exactly", () => {
    expect(t.hasTtsPrice("azure", "azure")).toBe(true);
    expect(t.hasTtsPrice("azure", "x")).toBe(false);
    expect(t.hasTtsPrice("evren", "azure")).toBe(false);
  });
  it("reports a price as present even before its effective date", () => {
    const future = createPricingTable({ llm: [entry("2999-01-01", 1)], tts: [] });
    expect(future.hasLlmPrice("gemini", "m")).toBe(true);
  });
});

const PEAK: PeakWindow = {
  multiplier: 2,
  timezone: "Europe/Istanbul",
  days: [1, 2, 3, 4, 5],
  start: "09:00",
  end: "18:00",
};

describe("isPeak", () => {
  it("handles Monday boundaries (Istanbul is UTC+3)", () => {
    expect(isPeak(new Date("2026-12-07T05:59:00Z"), PEAK)).toBe(false);
    expect(isPeak(new Date("2026-12-07T06:00:00Z"), PEAK)).toBe(true);
    expect(isPeak(new Date("2026-12-07T14:59:00Z"), PEAK)).toBe(true);
    expect(isPeak(new Date("2026-12-07T15:00:00Z"), PEAK)).toBe(false);
  });
  it("is peak on Friday afternoon, not on the weekend", () => {
    expect(isPeak(new Date("2026-12-11T14:30:00Z"), PEAK)).toBe(true);
    expect(isPeak(new Date("2026-12-12T09:00:00Z"), PEAK)).toBe(false);
    expect(isPeak(new Date("2026-12-13T09:00:00Z"), PEAK)).toBe(false);
  });
  it("uses the Istanbul weekday, not the UTC one", () => {
    expect(isPeak(new Date("2026-12-11T21:30:00Z"), PEAK)).toBe(false);

    expect(isPeak(new Date("2026-12-07T06:30:00Z"), PEAK)).toBe(true);
  });
});

describe("shipped pricing", () => {
  const t = loadPricingTable("config/pricing.json");
  const off = new Date("2026-12-07T05:00:00Z");
  const peak = new Date("2026-12-07T08:00:00Z");
  const usage = { inputTokens: 1_000_000, cachedInputTokens: 400_000, outputTokens: 100_000 };

  it("prices EVREN deepseek off-peak and peak with cached input", () => {
    const base = (600_000 * 0.567 + 400_000 * 0.011 + 100_000 * 2.268) / 1e6;
    const a = t.llmCost("evren", "deepseek-v4.1-flash", usage, off);
    expect(a.usd).toBe(0);
    expect(a.cr).toBeCloseTo(base, 9);
    expect(t.llmCost("evren", "deepseek-v4.1-flash", usage, peak).cr).toBeCloseTo(base * 2, 9);
  });

  it("prices voxcpm2 per minute off-peak and peak", () => {
    expect(t.ttsCost("evren", "voxcpm2", 60, off).cr).toBeCloseTo(0.002268, 9);
    expect(t.ttsCost("evren", "voxcpm2", 120, peak).cr).toBeCloseTo(0.002268 * 4, 9);
  });

  it("prices gemini-3.1-flash-lite incl. thoughts and no peak", () => {
    const u = { ...usage, thoughtTokens: 50_000 };
    const expected = (600_000 * 0.25 + 400_000 * 0.025 + 150_000 * 1.5) / 1e6;
    expect(t.llmCost("gemini", "gemini-3.1-flash-lite", u, peak).usd).toBeCloseTo(expected, 9);
    expect(t.llmCost("gemini", "gemini-3.1-flash-lite", u, off).usd).toBeCloseTo(expected, 9);
  });

  it.each(["gemini-3.8-flash", "gemini-3.6-flash"])("prices %s before and after the 2027-01-01 doubling", (m) => {
    const u = { ...usage, thoughtTokens: 50_000 };
    const before = (600_000 * 0.75 + 400_000 * 0.075 + 150_000 * 3.75) / 1e6;
    const after = (600_000 * 1.5 + 400_000 * 0.15 + 150_000 * 7.5) / 1e6;
    expect(t.hasLlmPrice("gemini", m)).toBe(true);
    expect(t.llmCost("gemini", m, u, new Date("2026-12-08T12:00:00Z")).usd).toBeCloseTo(before, 9);

    expect(t.llmCost("gemini", m, u, new Date("2026-12-31T20:59:00Z")).usd).toBeCloseTo(before, 9);
    expect(t.llmCost("gemini", m, u, new Date("2026-12-31T21:00:00Z")).usd).toBeCloseTo(after, 9);
    expect(t.llmCost("gemini", m, u, new Date("2027-03-01T12:00:00Z")).usd).toBeCloseTo(after, 9);
  });

  it("has a price for the default model", () => {
    expect(t.hasLlmPrice("gemini", loadGeminiConfig({}).model)).toBe(true);
  });

  it("prices gemini-3.6-flash at the 1.5/7.5 row exactly from the Istanbul midnight of 2027-01-01", () => {
    const u = { inputTokens: 1_000_000, outputTokens: 1_000_000 };
    expect(t.llmCost("gemini", "gemini-3.6-flash", u, new Date("2026-12-31T20:59:59.999Z")).usd).toBeCloseTo(4.5, 9);
    expect(t.llmCost("gemini", "gemini-3.6-flash", u, new Date("2026-12-31T21:00:00.000Z")).usd).toBeCloseTo(9, 9);
  });

  it("keeps the default job reserve above a typical gemini-3.6-flash job at the 2027 price", () => {
    const typical = { inputTokens: 11_000, outputTokens: 7_100 };
    const cost = t.llmCost("gemini", "gemini-3.6-flash", typical, new Date("2027-01-01T00:00:00+03:00")).usd;
    expect(cost).toBeCloseTo((11_000 * 1.5 + 7_100 * 7.5) / 1e6, 9);
    expect(loadLimitsConfig({}).jobCostReserveUsd).toBeGreaterThanOrEqual(cost);
  });
});

describe("shipped pricing covers the EVREN chain", () => {
  const table = loadPricingTable("config/pricing.json");
  it.each([...DEFAULT_EVREN_MODELS])("has a CR price for %s", (model) => {
    expect(table.hasLlmPrice("evren", model)).toBe(true);
    const cost = table.llmCost(
      "evren",
      model,
      { inputTokens: 1_000_000, outputTokens: 1_000_000 },
      new Date("2026-12-12T22:00:00Z"),
    );
    expect(cost.usd).toBe(0);
    expect(cost.cr).toBeGreaterThan(0);
  });
  it("applies the weekday peak multiplier to qwen and glm", () => {
    const u = { inputTokens: 1_000_000, outputTokens: 0 };
    const offPeak = new Date("2026-12-12T10:00:00Z");
    const peak = new Date("2026-12-14T09:00:00Z");
    expect(table.llmCost("evren", "qwen3.8-flash-next", u, offPeak).cr).toBeCloseTo(0.567, 6);
    expect(table.llmCost("evren", "qwen3.8-flash-next", u, peak).cr).toBeCloseTo(1.134, 6);
    expect(table.llmCost("evren", "glm-5.3", u, offPeak).cr).toBeCloseTo(5.293, 6);
    expect(table.llmCost("evren", "glm-5.3", u, peak).cr).toBeCloseTo(10.586, 6);
  });
  it("prices gemma-4-31b per 1M tokens with cached input and the weekday peak", () => {
    const offPeak = new Date("2026-12-22T17:00:00Z");
    const peak = new Date("2026-12-22T08:00:00Z");
    const u = { inputTokens: 1_000_000, outputTokens: 1_000_000, cachedInputTokens: 500_000 };
    const expected = 0.5 * 0.378 + 0.5 * 0.045 + 1.285;
    expect(table.llmCost("evren", "gemma-4-31b", u, offPeak).cr).toBeCloseTo(expected, 9);
    expect(table.llmCost("evren", "gemma-4-31b", u, peak).cr).toBeCloseTo(expected * 2, 9);
  });
  it("skips the peak multiplier on 2027-01-01 for every EVREN entry", () => {
    const holiday = new Date("2027-01-01T09:00:00Z");
    const u = { inputTokens: 1_000_000, outputTokens: 0 };
    for (const model of DEFAULT_EVREN_MODELS) {
      const base = table.llmCost("evren", model, u, new Date("2027-01-02T09:00:00Z")).cr;
      expect(table.llmCost("evren", model, u, holiday).cr).toBeCloseTo(base, 9);
    }
    expect(table.ttsCost("evren", "voxcpm2", 60, holiday)).toEqual(
      table.ttsCost("evren", "voxcpm2", 60, new Date("2027-01-02T09:00:00Z")),
    );
    expect(table.ttsCost("evren", "voxcpm2", 60, new Date("2026-12-31T09:00:00Z")).cr).toBeCloseTo(0.002268 * 2, 9);
  });
});
