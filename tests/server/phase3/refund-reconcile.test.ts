import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { JobCost } from "../../../src/core/ports";
import type { CreditLedger } from "../../../src/core/ports/credit-ledger";
import { systemClock } from "../../../src/server/adapters/clock";
import { PgQuotaService, QuotaCreditLedger } from "../../../src/server/db/adapters/quota";
import { quotaDebits } from "../../../src/server/db/schema";
import { INPUT, makeRig, newJobId, until, type Rig } from "./support";

const ENV = { QUOTA_DAILY: "2", SPEND_CAP_USD_DAILY: "1", JOB_COST_RESERVE_USD: "0.05", RECOVERY_STALE_MS: "0" };

let rig: Rig;
beforeEach(async () => {
  rig = await makeRig();
});
afterEach(() => rig.cleanup());

const spentCost = {
  usedFallback: false,
  costUsd: 0.01,
  attempts: [],
  inputTok: 100,
  outputTok: 50,
  cachedTok: 0,
  thoughtTok: 0,
  costCr: 0,
  ttsSeconds: 0,
};

async function seedFailed(b: Awaited<ReturnType<Rig["boot"]>>, code: string, cost?: JobCost): Promise<string> {
  const id = newJobId();
  const now = Date.now();
  await b.c.jobStore.insert(
    { id, input: INPUT, status: "queued", createdAt: now, updatedAt: now },
    { quotaKind: "system", ownerId: null },
  );
  await b.c.ledger.debit(id, "system", null);
  await b.c.jobStore.update(id, {
    status: "failed",
    error: { stage: "tts", code, message: "x" },
    ...(cost ? { cost } : {}),
  });
  return id;
}

describe("refund reconcile in recovery", () => {
  it("refunds today's debit of a failed job with no provider spend, once", async () => {
    const b = await rig.boot(ENV);
    await seedFailed(b, "tts_failed");
    expect(await b.c.ledger.get("system", null)).toBe(1);
    await b.c.recover();
    expect(await b.c.ledger.get("system", null)).toBe(2);
    await b.c.recover();
    expect(await b.c.ledger.get("system", null)).toBe(2);
  });

  it("leaves a recently failed job alone until the stale grace has passed", async () => {
    const b = await rig.boot({ ...ENV, RECOVERY_STALE_MS: "60000" });
    await seedFailed(b, "tts_failed");
    await b.c.recover();
    expect(await b.c.ledger.get("system", null)).toBe(1);
  });

  it("keeps the debit of a job cancelled after provider spend", async () => {
    const b = await rig.boot(ENV);
    await seedFailed(b, "cancelled", spentCost);
    await b.c.recover();
    expect(await b.c.ledger.get("system", null)).toBe(1);
  });

  it("refunds a cancelled job whose only cost is the intent router", async () => {
    const b = await rig.boot(ENV);
    const intent = { mode: "educational" as const, prob: 0.9, model: "m", ms: 1, costCr: 3 };
    await seedFailed(b, "cancelled", { ...spentCost, inputTok: 0, outputTok: 0, costUsd: 0, costCr: 0, intent });
    await b.c.recover();
    expect(await b.c.ledger.get("system", null)).toBe(2);
  });

  it("keeps the debit when intent cost is accompanied by LLM cost credits", async () => {
    const b = await rig.boot(ENV);
    const intent = { mode: "educational" as const, prob: 0.9, model: "m", ms: 1, costCr: 3 };
    await seedFailed(b, "cancelled", { ...spentCost, inputTok: 0, outputTok: 0, costUsd: 0, costCr: 2, intent });
    await b.c.recover();
    expect(await b.c.ledger.get("system", null)).toBe(1);
  });

  it("refunds a cancelled job that never spent anything", async () => {
    const b = await rig.boot(ENV);
    await seedFailed(b, "cancelled");
    await b.c.recover();
    expect(await b.c.ledger.get("system", null)).toBe(2);
  });

  it("uses persisted cost, not process memory, for the cancel-after-spend rule", async () => {
    const first = await rig.boot(ENV);
    await seedFailed(first, "cancelled", spentCost);
    const second = await rig.boot(ENV);
    await second.c.recover();
    expect(await second.c.ledger.get("system", null)).toBe(1);
  });

  it("retries a failing refund and reconciles later when it keeps failing", async () => {
    const quota = new PgQuotaService(rig.db.db, { daily: 2 }, systemClock);
    const real = new QuotaCreditLedger(quota);
    let failing = true;
    let attempts = 0;
    const flaky: CreditLedger = {
      get: (k, o) => real.get(k, o),
      debit: (j, k, o) => real.debit(j, k, o),
      refund: async (j, k, o) => {
        attempts++;
        if (failing) throw new Error("db blip");
        return real.refund(j, k, o);
      },
      failedDebitJobIds: () => real.failedDebitJobIds(),
    };
    const b = await rig.boot(ENV, { ledger: flaky });
    const id = newJobId();
    const now = Date.now();
    b.c.repository.create(INPUT);
    await b.c.jobStore.insert(
      { id, input: INPUT, status: "queued", createdAt: now, updatedAt: now },
      { quotaKind: "system", ownerId: null },
    );
    await flaky.debit(id, "system", null);
    await b.c.jobStore.update(id, { status: "failed", error: { stage: "tts", code: "tts_failed", message: "x" } });
    await b.c.recover();
    expect(attempts).toBe(2);
    expect(b.logs.join("\n")).toContain("credit.refund_failed");
    expect(b.logs.join("\n")).toContain(id);
    expect(await real.get("system", null)).toBe(1);
    failing = false;
    await b.c.recover();
    expect(await real.get("system", null)).toBe(2);
  });
});

describe("a failure after a successful submit", () => {
  it("still returns 202 with a fallback balance and debits exactly once", async () => {
    const quota = new PgQuotaService(rig.db.db, { daily: 2 }, systemClock);
    const real = new QuotaCreditLedger(quota);
    let debited = false;
    const ledger: CreditLedger = {
      get: async (k, o) => {
        if (debited) throw new Error("db blip after submit");
        return real.get(k, o);
      },
      debit: async (j, k, o) => {
        const r = await real.debit(j, k, o);
        debited = true;
        return r;
      },
      refund: (j, k, o) => real.refund(j, k, o),
    };
    const b = await rig.boot(ENV, { ledger });
    const res = await b.post();
    expect(res.status).toBe(202);
    expect(res.json.balance).toBeUndefined();
    expect("balance" in res.json).toBe(false);
    expect(b.logs.join("\n")).toContain("job.post_submit_failed");
    await b.finish(res.json.job!.id);
    await until(async () => (await rig.db.db.select().from(quotaDebits)).length === 1, "single debit");
    expect(await rig.db.db.select().from(quotaDebits)).toHaveLength(1);
  });
});
