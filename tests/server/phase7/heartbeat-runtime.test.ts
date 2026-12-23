import { count, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { JobStore } from "../../../src/core/ports/job-store";
import { jobs, spendDaily } from "../../../src/server/db/schema";
import { Hold, holdLlm, INPUT, makeRig, newJobId, TEST_USER, until, type Rig } from "../phase3/support";

const BASE = { SPEND_CAP_USD_DAILY: "1", JOB_COST_RESERVE_USD: "0.05" };
const LIVE = { ...BASE, HEARTBEAT_INTERVAL_MS: "20", RECOVERY_STALE_MS: "200", RECOVERY_INTERVAL_MS: "0" };
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

let rig: Rig;
const holds: Hold[] = [];
beforeEach(async () => {
  rig = await makeRig();
});
afterEach(async () => {
  holds.splice(0).forEach((h) => h.open());
  await rig.cleanup();
});

function hold(): Hold {
  const h = new Hold();
  holds.push(h);
  return h;
}

async function beatOf(id: string): Promise<number | null> {
  const [row] = await rig.db.db.select({ b: jobs.heartbeatAt }).from(jobs).where(eq(jobs.id, id));
  return row?.b?.getTime() ?? null;
}

describe("job heartbeat in a live process", () => {
  it("advances heartbeat_at while a job is silent and stops after close", async () => {
    const h = hold();
    const base = await rig.boot(BASE);
    const a = await rig.boot(LIVE, { llmFactory: holdLlm(base.c, h) });
    const id = (await a.post()).json.job!.id;
    await until(() => h.waiting > 0, "the llm call");
    const first = await beatOf(id);
    await until(async () => ((await beatOf(id)) ?? 0) > (first ?? 0), "a newer heartbeat");
    h.open();
    await a.finish(id);
    await a.c.close();
    const [row] = await rig.db.db.select({ b: jobs.heartbeatAt }).from(jobs).where(eq(jobs.id, id));
    const frozen = row?.b?.getTime();
    await sleep(120);
    expect(await beatOf(id)).toBe(frozen ?? null);
  });

  it("a long silent running job is not claimed by another container sharing the DB", async () => {
    const h = hold();
    const base = await rig.boot(BASE);
    const a = await rig.boot(LIVE, { llmFactory: holdLlm(base.c, h) });
    const id = (await a.post()).json.job!.id;
    await until(() => h.waiting > 0, "the llm call");
    await sleep(500);

    const b = await rig.boot(LIVE);
    expect(await b.c.recover()).toEqual({ interrupted: 0, requeued: 0, failedQueued: 0 });
    expect((await b.c.jobStore.get(id))?.status).not.toBe("failed");

    h.open();
    const done = await a.finish(id);
    expect(done.status).toBe("ready");
    expect(await rig.reservations()).toBe(0);
  });

  it("a job whose owner stopped heartbeating is claimed after the stale window and settled once", async () => {
    const h = hold();
    const base = await rig.boot(BASE);
    const a = await rig.boot({ ...LIVE, HEARTBEAT_INTERVAL_MS: "0" }, { llmFactory: holdLlm(base.c, h) });
    const id = (await a.post()).json.job!.id;
    await until(() => h.waiting > 0, "the llm call");
    expect(await rig.reservations()).toBe(1);

    const b = await rig.boot(LIVE);
    expect(await b.c.recover()).toEqual({ interrupted: 0, requeued: 0, failedQueued: 0 });
    await sleep(300);
    expect(await b.c.recover()).toEqual({ interrupted: 1, requeued: 0, failedQueued: 0 });
    const row = await b.c.jobStore.get(id);
    expect(row?.status).toBe("failed");
    expect(row?.error?.code).toBe("INTERRUPTED");
    expect(await rig.reservations()).toBe(0);
    expect(await b.c.recover()).toEqual({ interrupted: 0, requeued: 0, failedQueued: 0 });
  });

  it("overlap: the old container keeps running and queued jobs while the new one recovers repeatedly", async () => {
    const h = hold();
    const base = await rig.boot(BASE);
    const a = await rig.boot(
      { ...LIVE, ADMIN_USER_IDS: TEST_USER },
      { llmFactory: holdLlm(base.c, h), maxConcurrent: 1 },
    );
    const running = (await a.post()).json.job!.id;
    await until(() => h.waiting > 0, "the llm call");
    const queued = (await a.post()).json.job!.id;
    expect((await a.c.jobStore.get(queued))?.status).toBe("queued");
    await sleep(400);

    const b = await rig.boot(LIVE);
    for (let i = 0; i < 3; i++) {
      expect(await b.c.recover()).toEqual({ interrupted: 0, requeued: 0, failedQueued: 0 });
      await sleep(100);
    }
    expect(b.c.repository.get(running)).toBeUndefined();
    expect(b.c.repository.get(queued)).toBeUndefined();
    expect((await b.c.jobStore.get(queued))?.status).toBe("queued");

    h.open();
    expect((await a.finish(running)).status).toBe("ready");
    expect((await a.finish(queued)).status).toBe("ready");
    expect(await rig.reservations()).toBe(0);
    const [{ n } = { n: 0 }] = await rig.db.db.select({ n: count() }).from(jobs).where(eq(jobs.status, "failed"));
    expect(n).toBe(0);
  });
});

describe("a job claimed by another process", () => {
  it("is aborted by the owner's next heartbeat and settled exactly once", async () => {
    const h = hold();
    const base = await rig.boot(BASE);
    const a = await rig.boot(
      { ...BASE, HEARTBEAT_INTERVAL_MS: "0", RECOVERY_STALE_MS: "100", RECOVERY_INTERVAL_MS: "0" },
      {
        llmFactory: holdLlm(base.c, h),
      },
    );
    const id = (await a.post()).json.job!.id;
    await until(() => h.waiting > 0, "the llm call");
    expect(await rig.reservations()).toBe(1);

    await sleep(250);
    const b = await rig.boot({
      ...BASE,
      HEARTBEAT_INTERVAL_MS: "0",
      RECOVERY_STALE_MS: "100",
      RECOVERY_INTERVAL_MS: "0",
    });
    expect(await b.c.recover()).toEqual({ interrupted: 1, requeued: 0, failedQueued: 0 });
    expect(await rig.reservations()).toBe(0);
    expect(a.c.repository.get(id)?.status).not.toBe("failed");

    await a.c.heartbeatNow();
    await until(() => a.c.repository.get(id)?.status === "failed", "the local abort");
    h.open();
    await a.c.orchestrator.drain();

    const row = await a.c.jobStore.get(id);
    expect(row?.status).toBe("failed");
    expect(row?.error?.code).toBe("INTERRUPTED");
    expect(a.logs.some((l) => l.includes("heartbeat.claimed_elsewhere"))).toBe(true);
    expect(await rig.reservations()).toBe(0);
    const spent = (await rig.db.db.select().from(spendDaily)).filter((r) => r.provider !== "__lock__");
    expect(spent.length).toBe(1);

    await a.c.heartbeatNow();
    expect(await rig.reservations()).toBe(0);
    expect((await rig.db.db.select().from(spendDaily)).filter((r) => r.provider !== "__lock__").length).toBe(1);
  });
});

describe("periodic recovery", () => {
  const TICK = { ...BASE, HEARTBEAT_INTERVAL_MS: "0", RECOVERY_STALE_MS: "40", RECOVERY_INTERVAL_MS: "30" };

  async function staleRunning(store: JobStore): Promise<string> {
    const id = newJobId();
    const old = Date.now() - 60_000;
    await store.insert(
      { id, input: INPUT, status: "llm", createdAt: old, updatedAt: old },
      { quotaKind: "system", ownerId: TEST_USER },
    );
    return id;
  }

  it("runs on an interval after recover() and stops on close", async () => {
    const b = await rig.boot(TICK);
    await b.c.recover();
    const first = await staleRunning(b.c.jobStore);
    await until(async () => (await b.c.jobStore.get(first))?.status === "failed", "the periodic tick");
    expect((await b.c.jobStore.get(first))?.error?.code).toBe("INTERRUPTED");

    await b.c.close();
    const second = await staleRunning(b.c.jobStore);
    await sleep(200);
    expect((await rig.db.db.select({ s: jobs.status }).from(jobs).where(eq(jobs.id, second)))[0]?.s).toBe("llm");
  });

  it("never overlaps recovery runs", async () => {
    const b = await rig.boot(TICK);
    await b.c.recover();
    await staleRunning(b.c.jobStore);
    await sleep(200);
    const done = b.logs.filter((l) => l.includes("recovery.done")).length;
    expect(done).toBeGreaterThan(0);
    const concurrent = await Promise.all([b.c.recover(), b.c.recover()]);
    expect(concurrent[0]).toBe(concurrent[1]);
  });
});
