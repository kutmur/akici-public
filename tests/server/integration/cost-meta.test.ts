import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FakeTtsEngine } from "../../../src/server/fakes/fake-tts";
import type { SynthesisJob, SynthesisResult, TtsEngine } from "../../../src/server/tts/engine";
import { costOf, PROMPT, startHarness, traceLines, type Harness } from "./harness";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const IN_PER_M = 0.1;
const OUT_PER_M = 0.4;

class StubAzure implements TtsEngine {
  readonly name = "azure";
  readonly extension = "wav";
  calls = 0;
  private readonly inner = new FakeTtsEngine({ sleeper: { sleep: async () => {} } });
  voiceFor(_lang: string): Promise<string> {
    return this.inner.voiceFor();
  }
  synthesize(jobs: SynthesisJob[], signal?: AbortSignal): Promise<SynthesisResult[]> {
    this.calls++;
    void signal;
    return this.inner.synthesize(jobs);
  }
}

describe("job cost in the job store and the trace", () => {
  it("records provider, tokens, price, tts seconds and attempts for a ready job", async () => {
    h = await startHarness({ FAKE_GEMINI: "ok" });
    const res = await h.post(PROMPT);
    const job = await h.finish(res.json.job!.id);
    expect(job.status).toBe("ready");

    const cost = costOf(h, job.id);
    const row = (await h.c.jobStore.get(job.id))?.cost;
    expect(row).toMatchObject({
      llmProvider: "gemini",
      llmModel: "fake-gemini",
      ttsProvider: "fake",
      usedFallback: false,
    });
    expect(row?.inputTok).toBe(cost.inputTok);
    expect(row?.outputTok).toBe(cost.outputTok);
    expect(row?.costUsd).toBeCloseTo(cost.costUsd, 12);
    const calls = cost.attempts.length;
    expect(calls).toBe(1);
    expect(cost).toMatchObject({
      llmProvider: "gemini",
      llmModel: "fake-gemini",
      ttsProvider: "fake",
      usedFallback: false,
      inputTok: 1200 * calls,
      outputTok: 3400 * calls,
      cachedTok: 0,
      thoughtTok: 0,
      costCr: 0,
    });
    expect(cost.costUsd).toBeCloseTo((1200 * calls * IN_PER_M + 3400 * calls * OUT_PER_M) / 1e6, 12);
    expect(cost.ttsSeconds).toBeGreaterThan(0);
    expect(cost.attempts[0]).toMatchObject({ provider: "gemini", model: "fake-gemini", ok: true });
  });

  it("puts a failing attempt into the job's own trace.jsonl", async () => {
    h = await startHarness({ FAKE_GEMINI: "error" });
    const job = await h.finish((await h.post(PROMPT)).json.job!.id);
    expect(job.status).toBe("ready");
    const failed = traceLines(h, job.id).filter((l) => l.msg === "llm.attempt_failed");
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({
      jobId: job.id,
      component: "llm",
      provider: "gemini",
      errorCode: "LLM_UNAVAILABLE",
      reason: "error",
    });
  });

  it("sums tokens over the generation and every repair call", async () => {
    h = await startHarness({ FAKE_FAIL_STAGE: "validating" });
    const job = await h.finish((await h.post(PROMPT)).json.job!.id);
    expect(job.status).toBe("failed");
    const cost = costOf(h, job.id);
    expect(cost.attempts).toHaveLength(3);
    expect(cost.inputTok).toBe(3600);
    expect(cost.outputTok).toBe(10200);
    expect(cost.costUsd).toBeCloseTo((3600 * IN_PER_M + 10200 * OUT_PER_M) / 1e6, 12);
  });

  it("writes one job.cost line right before the terminal line and no runtime keys", async () => {
    h = await startHarness({ FAKE_GEMINI: "ok" }, () => ({}));
    const job = await h.finish((await h.post(PROMPT)).json.job!.id);
    const lines = traceLines(h, job.id);
    const costLines = lines.filter((l) => l.msg === "job.cost");
    expect(costLines).toHaveLength(1);
    const at = lines.indexOf(costLines[0]!);
    expect(lines[at + 1]).toMatchObject({ msg: "job.ready" });
    expect(at + 2).toBe(lines.length);
    const raw = readFileSync(join(h.sb.outDir, job.id, "trace.jsonl"), "utf8");
    expect(raw).not.toMatch(/runtime/);
    expect(costLines[0]).toMatchObject({ llmProvider: "gemini", inputTok: 1200, outputTok: 3400 });
  });

  it("writes job.cost before job.failed for a failed job", async () => {
    h = await startHarness({ FAKE_GEMINI: "safety" });
    const job = await h.finish((await h.post(PROMPT)).json.job!.id);
    const lines = traceLines(h, job.id);
    expect(lines.at(-2)).toMatchObject({ msg: "job.cost", inputTok: 0, costUsd: 0 });
    expect(lines.at(-1)).toMatchObject({ msg: "job.failed", code: "PROMPT_REJECTED" });
  });
});

describe("TTS fallback through the pipeline", () => {
  it("uses the fallback engine when the primary fails and records azure", async () => {
    const azure = new StubAzure();
    h = await startHarness({ FAKE_FAIL_STAGE: "tts" }, () => ({ fallbackEngine: azure }));
    const job = await h.finish((await h.post(PROMPT)).json.job!.id);
    expect(job.status).toBe("ready");
    expect(azure.calls).toBeGreaterThan(0);
    const row = (await h.c.jobStore.get(job.id))?.cost;
    expect(row).toMatchObject({ ttsProvider: "azure", usedFallback: true });
    expect(row!.ttsSeconds).toBeGreaterThan(0);
    expect(costOf(h, job.id)).toMatchObject({ ttsProvider: "azure", usedFallback: true });
  });

  it("fails at tts when the primary fails and no fallback engine exists", async () => {
    h = await startHarness({ FAKE_FAIL_STAGE: "tts" });
    const job = await h.finish((await h.post(PROMPT)).json.job!.id);
    expect(job.status).toBe("failed");
    expect(job.error?.stage).toBe("tts");
  });

  it("does not touch the fallback engine when the primary succeeds", async () => {
    const azure = new StubAzure();
    h = await startHarness({}, () => ({ fallbackEngine: azure }));
    const job = await h.finish((await h.post(PROMPT)).json.job!.id);
    expect(job.status).toBe("ready");
    expect(azure.calls).toBe(0);
    expect(costOf(h, job.id).ttsProvider).toBe("fake");
  });
});
