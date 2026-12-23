import { describe, expect, it } from "vitest";
import { repairXml, checkXml } from "../../../src/author/stream";
import type { LlmClient } from "../../../src/core/ports";
import { ValidateStage } from "../../../src/server/pipeline/stages/validate";
import { nullLogger } from "../../../src/server/adapters/log";

function recordingLlm(signals: Array<AbortSignal | undefined>): LlmClient {
  return {
    async complete(_req, opts) {
      signals.push(opts?.signal);
      return { content: "<item/>" } as never;
    },
  };
}

describe("repair cancellation", () => {
  it("repairXml forwards the signal to the llm", async () => {
    const signals: Array<AbortSignal | undefined> = [];
    const signal = new AbortController().signal;
    await repairXml(recordingLlm(signals), checkXml("<item/>"), 1, () => {}, signal);
    expect(signals).toEqual([signal]);
  });

  it("ValidateStage passes ctx.signal when repairing", async () => {
    const signals: Array<AbortSignal | undefined> = [];
    const signal = new AbortController().signal;
    const ctx = { jobId: "j", signal, report() {}, log: nullLogger };
    await new ValidateStage(recordingLlm(signals)).run("<item/>", ctx).catch(() => {});
    expect(signals.length).toBeGreaterThan(0);
    expect(signals.every((s) => s === signal)).toBe(true);
  });
});
