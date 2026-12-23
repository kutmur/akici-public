import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MeResponse } from "../../../src/shared/contracts";
import { makeRig, type Booted, type Rig } from "./support";

const IGNORED_KEY = "zz-quota-http-key-0123456789abcdef";
const SYSTEM_MESSAGE = "Daily limit reached. Try again tomorrow.";

let rig: Rig;
beforeEach(async () => {
  rig = await makeRig();
});
afterEach(() => rig.cleanup());

interface ErrorBody {
  error: { code: string; message: string; kind?: string };
}
interface CreditsBody {
  balance: number;
  capacityLeft: boolean;
}

async function credits(b: Booted): Promise<CreditsBody> {
  const res = await b.req("/api/me");
  expect(res.status).toBe(200);
  const me = (await res.json()) as MeResponse;
  if (!me.quota) throw new Error("not signed in");
  return {
    balance: me.quota.balance,
    capacityLeft: me.capacityLeft,
  };
}

async function post(b: Booted, key?: string) {
  const res = await b.req("/api/jobs", {
    method: "POST",
    headers: { "content-type": "application/json", ...(key ? { "x-gemini-key": key } : {}) },
    body: JSON.stringify({ prompt: "Fotosentez nasil calisir?", language: "tr" }),
  });
  return { status: res.status, body: (await res.json()) as ErrorBody & { job?: { id: string }; balance?: number } };
}

describe("quota over HTTP", () => {
  it("does not let an X-Gemini-Key header bypass an exhausted system slot", async () => {
    const b = await rig.boot({ QUOTA_DAILY: "1" });
    const sys = await post(b);
    expect(sys.status).toBe(202);
    expect(sys.body.balance).toBe(0);
    expect((await credits(b)).balance).toBe(0);
    await b.finish(sys.body.job!.id);

    const keyed = await post(b, IGNORED_KEY);
    expect(keyed.status).toBe(403);
    expect(keyed.body.error).toEqual({ code: "INSUFFICIENT_CREDITS", message: SYSTEM_MESSAGE, kind: "system" });
  });

  it("rejects a system job with the system message and kind system once the slot is used", async () => {
    const b = await rig.boot({ QUOTA_DAILY: "1" });
    const first = await post(b);
    expect(first.status).toBe(202);
    await b.finish(first.body.job!.id);
    const second = await post(b);
    expect(second.status).toBe(403);
    expect(second.body.error).toEqual({ code: "INSUFFICIENT_CREDITS", message: SYSTEM_MESSAGE, kind: "system" });
  });

  it("reports balance and capacityLeft on /api/me", async () => {
    const b = await rig.boot({ QUOTA_DAILY: "2" });
    expect(await credits(b)).toEqual({ balance: 2, capacityLeft: true });
    const sys = await post(b);
    expect(sys.status).toBe(202);
    expect(await credits(b)).toEqual({ balance: 1, capacityLeft: true });
  });

  it("keeps capacityLeft true when only the Gemini spend cap is used up", async () => {
    const b = await rig.boot({ SPEND_CAP_USD_DAILY: "0.01", JOB_COST_RESERVE_USD: "0.05" });
    const res = await credits(b);
    expect(res.capacityLeft).toBe(true);
    expect(res.balance).toBeGreaterThan(0);
  });

  it("returns a failed job's slot", async () => {
    const b = await rig.boot({ QUOTA_DAILY: "1", FAKE_FAIL_STAGE: "tts" });
    const first = await post(b);
    expect(first.status).toBe(202);
    expect((await b.finish(first.body.job!.id)).status).toBe("failed");
    await b.c.orchestrator.drain();
    expect((await credits(b)).balance).toBe(1);
  });
});
