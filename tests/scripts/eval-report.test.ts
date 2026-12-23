import { describe, expect, it } from "vitest";
import {
  markdownTable,
  median,
  percentile,
  renderReport,
  summarizeModel,
  type EvalRecord,
} from "../../scripts/eval/report";

function rec(over: Partial<EvalRecord>): EvalRecord {
  return {
    model: "m1",
    promptIndex: 0,
    prompt: "p",
    ok: true,
    passed: true,
    totalMs: 1000,
    costUsd: 0,
    costCr: 0,
    repairRounds: 0,
    ...over,
  };
}

describe("eval report stats", () => {
  it("computes median and nearest-rank percentile", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([1, 2, 3, 4])).toBe(2.5);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 90)).toBe(9);
    expect(percentile([], 90)).toBe(0);
  });

  it("summarizes a model, excluding errored calls from latency", () => {
    const records = [
      rec({ promptIndex: 0, totalMs: 1000, firstProgressMs: 200, inputTokens: 100, outputTokens: 300, costUsd: 0.01 }),
      rec({
        promptIndex: 1,
        totalMs: 3000,
        firstProgressMs: 400,
        inputTokens: 200,
        outputTokens: 500,
        repairRounds: 2,
      }),
      rec({ promptIndex: 2, ok: false, passed: false, errorCode: "429", totalMs: 50 }),
      rec({ model: "other", promptIndex: 0, totalMs: 9999 }),
    ];
    const s = summarizeModel("m1", records);
    expect(s.runs).toBe(3);
    expect(s.errors).toBe(1);
    expect(s.passRate).toBeCloseTo(2 / 3);
    expect(s.avgLatencyMs).toBe(2000);
    expect(s.avgFirstProgressMs).toBe(300);
    expect(s.avgInputTokens).toBe(150);
    expect(s.avgOutputTokens).toBe(400);
    expect(s.avgCostUsd).toBeCloseTo(0.005);
    expect(s.avgRepairRounds).toBe(1);
  });

  it("handles a model with no runs", () => {
    const s = summarizeModel("none", []);
    expect(s.runs).toBe(0);
    expect(s.passRate).toBe(0);
    expect(s.avgLatencyMs).toBe(0);
  });
});

describe("eval report rendering", () => {
  it("renders a markdown table and escapes pipes", () => {
    expect(markdownTable(["a", "b"], [["x|y", "2"]])).toBe("| a | b |\n|---|---|\n| x/y | 2 |");
  });

  it("renders summary and per-prompt tables", () => {
    const md = renderReport({
      date: "2026-12-06",
      partial: true,
      skipped: ["EVREN (not configured)"],
      records: [
        rec({ prompt: "Konu bir" }),
        rec({ model: "m2", prompt: "Konu bir", ok: false, passed: false, errorCode: "503" }),
      ],
    });
    expect(md).toContain("# LLM eval 2026-12-06");
    expect(md).toContain("Partial run");
    expect(md).toContain("Skipped: EVREN (not configured)");
    expect(md).toContain("| m1 | 1 | 100% |");
    expect(md).toContain("error 503");
    expect(md).toContain("| 01 | Konu bir | pass 1.0s r0 | error 503 |");
  });
});
