import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { SpendLedger } from "../../../src/core/ports";
import { systemClock } from "../../../src/server/adapters/clock";
import { FileSpendLedger } from "../../../src/server/adapters/fs/spend-ledger";
import { tempDir } from "../../support/tmp";
import { TEST_USER, withTestAuth } from "../pipeline/helpers";
import { costOf, Gate, PROMPT, startHarness, until, type Harness } from "./harness";
import type { MeResponse } from "../../../src/shared/contracts";

const VOICE_MESSAGE = "Today's voice capacity is used up. Try again tomorrow.";
const RESERVE = 0.05;

const temps: Array<ReturnType<typeof tempDir>> = [];
let h: Harness | undefined;
afterEach(async () => {
  temps.splice(0).forEach((t) => t.cleanup());
  await h?.close();
  h = undefined;
});

const credits = async (hh: Harness) => {
  const me = JSON.parse((await hh.get("/api/me")).text) as MeResponse;
  return { balance: me.quota ? me.quota.balance : Number.NaN, capacityLeft: me.capacityLeft };
};

async function gated(env: Record<string, string> = {}) {
  const gates: Gate[] = [];
  const hh = await startHarness({ JOB_COST_RESERVE_USD: String(RESERVE), ...env }, (base) => ({
    maxConcurrent: 1,
    llmFactory: (rt, cost) => {
      const g = new Gate(base.llmFactory(rt, cost));
      gates.push(g);
      return g;
    },
  }));
  return { hh, gates };
}

describe("capacity and spend", () => {
  it("rejects a system job with the voice message when the CR cap is zero", async () => {
    h = await startHarness({ SPEND_CAP_CR_DAILY: "0" });
    expect((await credits(h)).capacityLeft).toBe(false);
    const res = await h.post(PROMPT);
    expect(res.status).toBe(503);
    expect(res.json.error).toEqual({ code: "CAPACITY_EXHAUSTED", message: VOICE_MESSAGE, capacity: "cr" });
    expect(h.c.repository.list()).toHaveLength(0);
  });

  it("serves the job from EVREN, not Gemini, when the Gemini USD cap is zero", async () => {
    h = await startHarness({ SPEND_CAP_USD_DAILY: "0" });
    const before = (await credits(h)).balance;
    const res = await h.post(PROMPT);
    expect(res.status).toBe(202);
    const job = await h.finish(res.json.job!.id);
    expect(job.status).toBe("ready");
    const cost = costOf(h, job.id);
    expect(cost.attempts.map((a) => a.provider)).toEqual(["evren"]);
    expect(cost.llmProvider).toBe("evren");
    expect(h.logs.some((l) => l.includes("llm.gemini_capped"))).toBe(true);
    expect((await credits(h)).balance).toBe(before - 1);
  });

  it("skips Gemini once committed Gemini spend has reached the cap", async () => {
    h = await startHarness({ SPEND_CAP_USD_DAILY: "1" });
    await h.c.spend.reserve("c0ffee00-0000-4000-8000-000000000001", 0.01);
    await h.c.spend.commit("c0ffee00-0000-4000-8000-000000000001", {
      provider: "gemini",
      usd: 1,
      cr: 0,
      countUsd: true,
    });
    const res = await h.post(PROMPT);
    expect(res.status).toBe(202);
    const job = await h.finish(res.json.job!.id);
    expect(costOf(h, job.id).attempts.map((a) => a.provider)).toEqual(["evren"]);
  });

  it("skips Gemini when the job reservation would exceed the cap", async () => {
    h = await startHarness({ SPEND_CAP_USD_DAILY: "0.03", JOB_COST_RESERVE_USD: String(RESERVE) });
    const res = await h.post(PROMPT);
    expect(res.status).toBe(202);
    const job = await h.finish(res.json.job!.id);
    expect(costOf(h, job.id).attempts[0]?.provider).toBe("evren");
  });

  it("calls Gemini first while the cap has room", async () => {
    h = await startHarness({ SPEND_CAP_USD_DAILY: "1" });
    const res = await h.post(PROMPT);
    const job = await h.finish(res.json.job!.id);
    expect(costOf(h, job.id).attempts[0]?.provider).toBe("gemini");
    expect(h.logs.some((l) => l.includes("llm.gemini_capped"))).toBe(false);
  });

  it("reports capacityLeft true while EVREN can serve, and false only when the CR cap is zero", async () => {
    h = await startHarness({ SPEND_CAP_USD_DAILY: "1" });
    expect((await credits(h)).capacityLeft).toBe(true);
    await h.close();
    h = await startHarness({ SPEND_CAP_USD_DAILY: "0" });
    expect((await credits(h)).capacityLeft).toBe(true);
    await h.close();
    h = await startHarness({ SPEND_CAP_CR_DAILY: "0" });
    expect((await credits(h)).capacityLeft).toBe(false);
  });

  it("reserves while a system job runs, then commits the real cost when it is ready", async () => {
    const g = await gated({ SPEND_CAP_USD_DAILY: "1" });
    h = g.hh;
    expect((await h.c.spend.remaining()).usd).toBeCloseTo(1, 10);
    const res = await h.post(PROMPT);
    const id = res.json.job!.id;
    await until(() => g.gates[0]?.waiters.length === 1, "the LLM call");
    expect((await h.c.spend.remaining()).usd).toBeCloseTo(1 - RESERVE, 10);
    g.gates[0]!.releaseAll();
    expect((await h.finish(id)).status).toBe("ready");
    const rem = await h.c.spend.remaining();

    expect(rem.usd).toBeLessThan(1);
    expect(rem.usd).toBeGreaterThan(1 - RESERVE);
  });

  it("releases the reservation when a running job is cancelled", async () => {
    const g = await gated({ SPEND_CAP_USD_DAILY: "1" });
    h = g.hh;
    const id = (await h.post(PROMPT)).json.job!.id;
    await until(() => g.gates[0]?.waiters.length === 1, "the LLM call");
    const del = await fetch(`${h.base}/api/jobs/${id}`, withTestAuth({ method: "DELETE" }));
    expect(del.status).toBe(204);
    const job = await h.finish(id);
    expect(job.error?.code).toBe("cancelled");
    await until(async () => (await h!.c.spend.remaining()).usd === 1, "the reservation to clear");
  });

  it("releases the reservation when a queued job is cancelled", async () => {
    const g = await gated({ SPEND_CAP_USD_DAILY: "1", ADMIN_USER_IDS: TEST_USER });
    h = g.hh;
    const first = (await h.post(PROMPT)).json.job!.id;
    await until(() => g.gates[0]?.waiters.length === 1, "the first LLM call");
    const second = (await h.post(PROMPT)).json.job!.id;
    expect(h.c.repository.get(second)?.status).toBe("queued");
    expect((await h.c.spend.remaining()).usd).toBeCloseTo(1 - 2 * RESERVE, 10);
    expect((await fetch(`${h.base}/api/jobs/${second}`, withTestAuth({ method: "DELETE" }))).status).toBe(204);
    expect((await h.finish(second)).error?.code).toBe("cancelled");
    await until(
      async () => Math.abs((await h!.c.spend.remaining()).usd - (1 - RESERVE)) < 1e-9,
      "the queued reservation to clear",
    );
    g.gates[0]!.releaseAll();
    await h.finish(first);
  });

  it("does not fail the job when the spend commit rejects", async () => {
    const tmp = tempDir("spend");
    temps.push(tmp);
    const real = new FileSpendLedger({ file: join(tmp.dir, "spend.json"), capUsd: 1, clock: systemClock });
    const broken: SpendLedger = {
      reserve: (id, usd) => real.reserve(id, usd),
      release: (id) => real.release(id),
      remaining: () => real.remaining(),
      commit: () => Promise.reject(new Error("disk full")),
    };
    h = await startHarness({}, () => ({ spend: broken }));
    const res = await h.post(PROMPT);
    expect(res.status).toBe(202);
    expect((await h.finish(res.json.job!.id)).status).toBe("ready");
    expect(h.logs.some((l) => l.includes("spend.commit_failed"))).toBe(true);
  });
});
