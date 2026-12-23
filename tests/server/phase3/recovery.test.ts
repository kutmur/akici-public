import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Container } from "../../../src/server/container";
import type { JobStore, StoredQuotaKind } from "../../../src/core/ports/job-store";
import { Hold, holdLlm, INPUT, makeRig, newJobId, until, type Rig } from "./support";

const ENV = { QUOTA_DAILY: "1", SPEND_CAP_USD_DAILY: "1", JOB_COST_RESERVE_USD: "0.05", RECOVERY_STALE_MS: "0" };

let rig: Rig;
beforeEach(async () => {
  rig = await makeRig();
});
afterEach(() => rig.cleanup());

async function seed(
  c: Container,
  status: "queued" | "tts" | "verifying",
  quotaKind: StoredQuotaKind = "system",
): Promise<string> {
  const id = newJobId();
  const now = Date.now();
  await c.jobStore.insert(
    { id, input: INPUT, status: "queued", createdAt: now, updatedAt: now },
    { quotaKind, ownerId: null },
  );
  if (status !== "queued") await c.jobStore.update(id, { status });
  if (quotaKind === "system") {
    await c.spend.reserve(id, 0.05);
    await c.ledger.debit(id, "system", null);
  }
  return id;
}

async function rowOf(store: JobStore, id: string) {
  const row = await store.get(id);
  if (!row) throw new Error("row missing");
  return row;
}

describe("recover() after a restart", () => {
  it("fails a running job with INTERRUPTED, releases its reservation and frees its quota slot", async () => {
    const before = await rig.boot(ENV);
    const id = await seed(before.c, "tts");
    expect(await rig.reservations()).toBe(1);
    expect(await before.c.ledger.get()).toBe(0);

    const after = await rig.boot(ENV);
    const summary = await after.c.recover();

    expect(summary).toEqual({ interrupted: 1, requeued: 0, failedQueued: 0 });
    const row = await rowOf(after.c.jobStore, id);
    expect(row.status).toBe("failed");
    expect(row.error).toMatchObject({ stage: "tts", code: "INTERRUPTED" });
    expect(await rig.reservations()).toBe(0);
    expect(await after.c.ledger.get()).toBe(1);
    expect((await after.req(`/api/jobs/${id}`)).status).toBe(200);
  });

  it("runs a queued system job again under its old id and keeps a single row", async () => {
    const before = await rig.boot(ENV);
    const id = await seed(before.c, "queued");

    const after = await rig.boot(ENV);
    const summary = await after.c.recover();
    expect(summary).toEqual({ interrupted: 0, requeued: 1, failedQueued: 0 });
    expect(after.c.repository.get(id)).toBeDefined();

    const done = await after.finish(id);
    expect(done.status).toBe("ready");
    await after.c.orchestrator.drain();
    expect(await rig.rowCount(id)).toBe(1);
    expect(await rowOf(after.c.jobStore, id)).toMatchObject({ status: "ready", artifactPrefix: `jobs/${id}` });
    expect(await rig.reservations()).toBe(0);
  });

  it("fails a queued cache job with INTERRUPTED because it cannot be replayed", async () => {
    const before = await rig.boot(ENV);
    const id = await seed(before.c, "queued", "cache");

    const after = await rig.boot(ENV);
    expect(await after.c.recover()).toEqual({ interrupted: 0, requeued: 0, failedQueued: 1 });

    const row = await rowOf(after.c.jobStore, id);
    expect(row.status).toBe("failed");
    expect(row.error?.code).toBe("INTERRUPTED");
    expect(after.c.repository.get(id)).toBeUndefined();
  });

  it("fails a recovered job past the queue limit with the restart message and refunds it", async () => {
    const hold = new Hold();
    const base = await rig.boot({ ...ENV, QUOTA_DAILY: "2" });
    const a = await seed(base.c, "queued");
    const b = await seed(base.c, "queued");
    expect(await base.c.ledger.get()).toBe(0);

    const after = await rig.boot(
      { ...ENV, QUOTA_DAILY: "2" },
      { maxConcurrent: 1, maxQueued: 0, llmFactory: holdLlm(base.c, hold) },
    );
    const summary = await after.c.recover();
    expect(summary).toEqual({ interrupted: 0, requeued: 1, failedQueued: 1 });
    expect(after.logs.some((l) => l.includes("recovery.queue_full"))).toBe(true);
    expect(await rig.reservations()).toBe(1);
    expect(await after.c.ledger.get()).toBe(1);

    const ran = after.c.repository.get(a) ? a : b;
    const dropped = ran === a ? b : a;
    expect(after.c.repository.get(dropped)).toBeUndefined();
    const row = await rowOf(after.c.jobStore, dropped);
    expect(row.status).toBe("failed");
    expect(row.error).toMatchObject({ code: "INTERRUPTED", message: "The server restarted before this job started." });

    hold.open();
    expect((await after.finish(ran)).status).toBe("ready");
  });

  it("requeues a system job without a reservation when the Gemini cap refuses it, and fails the cache job", async () => {
    const base = await rig.boot(ENV);
    const id = await seed(base.c, "queued", "cache");

    const sysId = newJobId();
    await base.c.jobStore.insert(
      { id: sysId, input: INPUT, status: "queued", createdAt: Date.now(), updatedAt: Date.now() },
      { quotaKind: "system", ownerId: null },
    );

    const after = await rig.boot({ ...ENV, SPEND_CAP_USD_DAILY: "0.04" });
    expect(await after.c.recover()).toEqual({ interrupted: 0, requeued: 1, failedQueued: 1 });

    expect((await after.finish(sysId)).status).toBe("ready");
    const row = await rowOf(after.c.jobStore, sysId);
    expect(row.status).toBe("ready");
    expect((await rowOf(after.c.jobStore, id)).status).toBe("failed");
    expect(await rig.reservations()).toBe(0);
  });

  it("returns zero counts when nothing was left behind", async () => {
    const b = await rig.boot(ENV);
    expect(await b.c.recover()).toEqual({ interrupted: 0, requeued: 0, failedQueued: 0 });
    expect(b.logs.some((l) => l.includes("recovery.done"))).toBe(true);
  });

  it("counts every outcome of a mixed backlog and leaves finished jobs alone", async () => {
    const base = await rig.boot({ ...ENV, QUOTA_DAILY: "1000" });
    await seed(base.c, "tts");
    await seed(base.c, "verifying");
    await seed(base.c, "queued", "cache");
    const queued = await seed(base.c, "queued");
    const done = await base.post();
    await base.finish(done.json.job!.id);
    await base.c.orchestrator.drain();

    const after = await rig.boot({ ...ENV, QUOTA_DAILY: "1000" });
    expect(await after.c.recover()).toEqual({ interrupted: 2, requeued: 1, failedQueued: 1 });
    expect((await after.finish(queued)).status).toBe("ready");
    await after.c.orchestrator.drain();
    expect((await rowOf(after.c.jobStore, done.json.job!.id)).status).toBe("ready");
    expect(await after.c.jobStore.listNonTerminal()).toEqual([]);
  });

  it("settles a job a live container left in the llm stage when a second container recovers", async () => {
    const hold = new Hold();
    const first = await rig.boot(ENV);
    const live = await rig.boot(ENV, { llmFactory: holdLlm(first.c, hold) });
    const res = await live.post();
    const id = res.json.job!.id;
    await until(async () => (await live.c.jobStore.get(id))?.status === "llm", "the llm row");

    const restarted = await rig.boot(ENV);
    expect((await restarted.c.recover()).interrupted).toBe(1);
    expect((await rowOf(restarted.c.jobStore, id)).error?.code).toBe("INTERRUPTED");

    live.c.orchestrator.cancel(id);
    hold.open();
    await live.finish(id);
  });
});
