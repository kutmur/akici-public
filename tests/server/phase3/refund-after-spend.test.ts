import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { IntentInfo } from "../../../src/core/narration-mode";
import type { CostRecorder, SpendLedger, JobRuntime, LlmClient, LlmRequest, LlmResult } from "../../../src/core/ports";
import type { IntentRouter } from "../../../src/server/intent/router";
import { FakeTtsEngine } from "../../../src/server/fakes/fake-tts";
import type { SynthesisJob, SynthesisResult, TtsEngine } from "../../../src/server/tts/engine";
import { Hold, makeRig, until, type Rig, TEST_USER } from "./support";

const ENV = { QUOTA_DAILY: "1", SPEND_CAP_USD_DAILY: "1", JOB_COST_RESERVE_USD: "0.05" };

let rig: Rig;
beforeEach(async () => {
  rig = await makeRig();
});
afterEach(() => rig.cleanup());

function holdingEngine(h: Hold): TtsEngine {
  const inner = new FakeTtsEngine({ sleeper: { sleep: async () => {} } });
  return {
    name: inner.name,
    extension: inner.extension,
    voiceFor: () => inner.voiceFor(),
    async synthesize(jobs: SynthesisJob[], signal?: AbortSignal): Promise<SynthesisResult[]> {
      await h.wait(signal);
      return inner.synthesize(jobs);
    },
  };
}

function spendingLlm(base: { llmFactory: (r: JobRuntime, c: CostRecorder) => LlmClient }, spend: boolean) {
  return (runtime: JobRuntime, cost: CostRecorder): LlmClient => {
    const inner = base.llmFactory(runtime, cost);
    return {
      async complete(req: LlmRequest, opts?: Parameters<LlmClient["complete"]>[1]): Promise<LlmResult> {
        const res = await inner.complete(req, opts);
        if (spend) {
          cost.recordLlm({
            provider: "gemini",
            model: "gemini-test",
            usage: { inputTokens: 1000, outputTokens: 500 },
          });
        }
        return res;
      },
    };
  };
}

describe("refund only when no provider spend happened", () => {
  it("keeps the credit when the user cancels after the LLM was billed", async () => {
    const h = new Hold();
    const base = await rig.boot(ENV);
    const b = await rig.boot(ENV, { engine: holdingEngine(h), llmFactory: spendingLlm(base.c, true) });
    const res = await b.post();
    expect(res.status).toBe(202);
    const id = res.json.job!.id;
    await until(() => h.waiting > 0, "tts to park");
    expect(b.c.orchestrator.cancel(id)).toBe(true);
    const job = await b.finish(id);
    expect(job.status).toBe("failed");
    await b.c.orchestrator.drain();
    h.open();
    await until(async () => (await b.c.jobStore.get(id))?.status === "failed", "row failed");
    expect(await b.c.ledger.get("system", TEST_USER)).toBe(0);
    expect(b.logs.join("\n")).toContain("credit.refund_skipped");
  });
});

describe("intent cost is committed when a request is rejected", () => {
  function costly(costCr: number): IntentRouter {
    return {
      async decide(): Promise<IntentInfo> {
        return { mode: "educational", prob: 0.9, model: "costly", ms: 0, costCr };
      },
    };
  }

  function recordingSpend(cr: number | null): { spend: SpendLedger; commits: Array<{ cr: number; usd: number }> } {
    const commits: Array<{ cr: number; usd: number }> = [];
    const spend: SpendLedger = {
      reserve: async () => undefined,
      commit: async (_id, actual) => void commits.push({ cr: actual.cr, usd: actual.usd }),
      release: async () => undefined,
      remaining: async () => ({ usd: 10, cr, day: "2026-01-01" }),
    };
    return { spend, commits };
  }

  it("books the intent CR when the request is rejected after the decision", async () => {
    const { spend, commits } = recordingSpend(0);
    const b = await rig.boot({ QUOTA_DAILY: "5" }, { intent: costly(3), spend });
    const res = await b.post();
    expect(res.status).toBe(503);
    expect(commits).toEqual([{ cr: 3, usd: 0 }]);
  });
});
