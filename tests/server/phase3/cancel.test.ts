import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeTtsEngine } from "../../../src/server/fakes/fake-tts";
import type { SynthesisJob, SynthesisResult, TtsEngine } from "../../../src/server/tts/engine";
import { createPassthroughTranscoder } from "../../../src/server/audio/passthrough";
import type { Transcoder } from "../../../src/server/audio/transcode";
import { Hold, holdLlm, makeRig, newJobId, until, type Booted, type Rig, TEST_USER } from "./support";

const ENV = { QUOTA_DAILY: "1", SPEND_CAP_USD_DAILY: "1", JOB_COST_RESERVE_USD: "0.05" };

let rig: Rig;
const holds: Hold[] = [];
const hold = (): Hold => {
  const h = new Hold();
  holds.push(h);
  return h;
};
beforeEach(async () => {
  rig = await makeRig();
});
afterEach(async () => {
  holds.splice(0).forEach((h) => h.open());
  await rig.cleanup();
});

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

async function submitParked(b: Booted, h: Hold): Promise<string> {
  const res = await b.post();
  expect(res.status).toBe(202);
  const id = res.json.job!.id;
  await until(() => h.waiting > 0, "the stage to park");
  return id;
}

async function expectCleanlyCancelled(b: Booted, id: string, refunded = true): Promise<void> {
  const job = await b.finish(id);
  expect(job.status).toBe("failed");
  expect(job.error?.code).toBe("cancelled");
  await b.c.orchestrator.drain();
  const row = await b.c.jobStore.get(id);
  expect(row?.status).toBe("failed");
  expect(row?.error?.code).toBe("cancelled");
  expect(row?.artifactPrefix).toBeUndefined();
  expect(await b.c.ledger.get("system", TEST_USER)).toBe(refunded ? 1 : 0);
  expect(await rig.reservations()).toBe(0);
  expect(rig.publicKeys(`jobs/${id}/`)).toEqual([]);
  expect(rig.privateKeys(`jobs/${id}/`).filter((k) => !k.endsWith("trace.jsonl"))).toEqual([]);
}

describe("cancel end to end", () => {
  it("cancels during llm: failed cancelled, quota refunded, spend released", async () => {
    const h = hold();
    const base = await rig.boot(ENV);
    const b = await rig.boot(ENV, { llmFactory: holdLlm(base.c, h) });
    const id = await submitParked(b, h);
    expect(await b.c.ledger.get("system", TEST_USER)).toBe(0);
    expect(await rig.reservations()).toBe(1);

    expect(b.c.orchestrator.cancel(id)).toBe(true);
    await expectCleanlyCancelled(b, id);
  });

  it("cancels during tts: failed cancelled, quota refunded, spend released", async () => {
    const h = hold();
    const b = await rig.boot(ENV, { engine: holdingEngine(h) });
    const id = await submitParked(b, h);
    expect(b.c.repository.get(id)?.status).toBe("tts");

    expect(b.c.orchestrator.cancel(id)).toBe(true);
    await expectCleanlyCancelled(b, id, false);
    expect(b.c.repository.get(id)?.error?.stage).toBe("tts");
  });

  it("cancels during the scene check and hands the abort signal to the checker", async () => {
    const h = hold();
    let captured: AbortSignal | undefined;
    let abortedAtStart: boolean | undefined;
    const b = await rig.boot(ENV, {
      sceneChecker: {
        check: async (_jobId, signal) => {
          captured = signal;
          abortedAtStart = signal?.aborted;
          await h.wait(signal);
          return [];
        },
      },
    });
    const id = await submitParked(b, h);
    expect(captured).toBeDefined();
    expect(abortedAtStart).toBe(false);

    b.c.orchestrator.cancel(id);
    await expectCleanlyCancelled(b, id, false);
    expect(captured?.aborted).toBe(true);
    expect(b.c.repository.get(id)?.error?.stage).toBe("verifying");
  });

  it("cancels during publish: no artifact prefix on the row and no objects left in storage", async () => {
    const h = hold();
    const inner = createPassthroughTranscoder();
    const slow: Transcoder = {
      ext: inner.ext,
      contentType: inner.contentType,
      async transcode(wav, signal) {
        await h.wait(signal);
        return inner.transcode(wav, signal);
      },
    };
    const b = await rig.boot(ENV, { transcoder: slow });
    const id = await submitParked(b, h);

    expect(rig.privateKeys(`jobs/${id}/`)).toEqual([`jobs/${id}/explainer.xml`]);
    expect(rig.publicKeys(`jobs/${id}/`)).toEqual([]);

    b.c.orchestrator.cancel(id);
    await expectCleanlyCancelled(b, id, false);
  });
});

describe("POST /api/jobs/:id/cancel", () => {
  it("answers 202 for a running job, then 409 once it is terminal", async () => {
    const h = hold();
    const base = await rig.boot(ENV);
    const b = await rig.boot(ENV, { llmFactory: holdLlm(base.c, h) });
    const id = await submitParked(b, h);

    const first = await b.req(`/api/jobs/${id}/cancel`, { method: "POST" });
    expect(first.status).toBe(202);
    expect(((await first.json()) as { job: { id: string } }).job.id).toBe(id);
    await b.finish(id);

    const second = await b.req(`/api/jobs/${id}/cancel`, { method: "POST" });
    expect(second.status).toBe(409);
    const body = (await second.json()) as { error: { code: string }; status?: string };
    expect(body.error.code).toBe("NOT_CANCELLABLE");
  });

  it("answers 409 for a finished job that only exists in the database", async () => {
    const first = await rig.boot();
    const res = await first.post();
    const id = res.json.job!.id;
    await first.finish(id);
    await first.c.orchestrator.drain();

    const restarted = await rig.boot();
    expect((await restarted.req(`/api/jobs/${id}/cancel`, { method: "POST" })).status).toBe(409);
  });

  it("answers 404 for unknown and malformed ids without touching the database layer", async () => {
    const b = await rig.boot();
    for (const id of [newJobId(), "nope", "..%2F..%2Fetc%2Fpasswd", "x".repeat(300), "%00"]) {
      const res = await b.req(`/api/jobs/${id}/cancel`, { method: "POST" });
      expect(res.status, id).toBe(404);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe("NOT_FOUND");
    }
    expect(b.logs.some((l) => l.includes("Unhandled API error"))).toBe(false);
  });
});
