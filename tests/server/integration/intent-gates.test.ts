import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { IntentInfo } from "../../../src/core/narration-mode";
import type { IntentRouter } from "../../../src/server/intent/router";
import { makeRig, type Rig } from "../phase3/support";

let rig: Rig;
beforeEach(async () => {
  rig = await makeRig();
});
afterEach(() => rig.cleanup());

function counting() {
  const calls: string[] = [];
  const intent: IntentRouter = {
    async decide(prompt): Promise<IntentInfo> {
      calls.push(prompt);
      return { mode: "educational", prob: 0.9, model: "counting", ms: 0, costCr: 0 };
    },
  };
  return { calls, intent };
}

describe("intent decision runs only after the cheap gates", () => {
  it("does not call the decider for a user without credits", async () => {
    const { calls, intent } = counting();
    const b = await rig.boot({ QUOTA_DAILY: "0" }, { intent });
    const res = await b.post({ prompt: "Fotosentez nedir", language: "tr" });
    expect(res.status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  it("does not call the decider for a flagged prompt", async () => {
    const { calls, intent } = counting();
    const b = await rig.boot({ QUOTA_DAILY: "5" }, { intent });
    const res = await b.post({ prompt: "kotu icerik [[flag]]", language: "tr" });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
    expect(calls).toHaveLength(0);
  });

  it("calls the decider once for an allowed prompt", async () => {
    const { calls, intent } = counting();
    const b = await rig.boot({ QUOTA_DAILY: "5" }, { intent });
    const res = await b.post({ prompt: "Fotosentez nedir", language: "tr" });
    expect(res.status).toBe(202);
    expect(calls).toHaveLength(1);
  });
});
