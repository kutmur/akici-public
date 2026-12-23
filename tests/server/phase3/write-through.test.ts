import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Job } from "../../../src/core/ports";
import type { JobStore, JobStorePatch } from "../../../src/core/ports/job-store";
import type { DbHandle } from "../../../src/server/db/client";
import { createLogger } from "../../../src/server/adapters/log";
import { JobWriteThrough } from "../../../src/server/jobs/write-through";
import { Hold, holdLlm, INPUT, makeRig, newJobId, TEST_USER, until, type Rig } from "./support";

function job(id: string): Job {
  return { id, input: INPUT, status: "queued", createdAt: 1, updatedAt: 1 };
}

function recordingStore(opts: { gate?: Hold; failUpdates?: boolean } = {}) {
  const calls: string[] = [];
  const updates: JobStorePatch[] = [];
  const known = new Set<string>();
  let parked = false;
  const store: JobStore = {
    async insert(j) {
      calls.push("insert");
      if (opts.gate && !parked) {
        parked = true;
        await opts.gate.wait();
      }
      known.add(j.id);
    },
    async heartbeat() {
      return 0;
    },
    claimedElsewhere: async () => [],
    async update(_id, patch) {
      calls.push("update");
      if (opts.failUpdates) throw new Error("db down");
      updates.push(patch);
    },
    async get(id) {
      return known.has(id) ? ({ id } as never) : null;
    },
    claimInterrupted: async () => false,
    claimQueued: async () => false,
    listNonTerminal: async () => [],
    listReady: async () => [],
    findReadyByPromptHash: async () => null,
    getBySlug: async () => null,
    listPublic: async () => ({ items: [], nextCursor: null }),
    listMine: async () => ({ items: [], nextCursor: null }),
    findCacheSource: async () => null,
    softDelete: async () => false,
    softDeleteAny: async () => false,
    softDeleteCopies: async () => [],
    setVisibility: async () => false,
    markAdminReviewed: async () => false,
    markStoragePurged: async () => false,
    setModeration: async () => false,
    unlistCopies: async () => 0,
    listCopyIds: async () => [],
    listForModerationSweep: async () => [],
    listForReconcile: async () => [],
    listPublicIdsByOwner: async () => [],
    countToday: async () => 0,
  };
  return { store, calls, updates };
}

describe("JobWriteThrough", () => {
  it("lands the insert before any update, even when the insert is slow", async () => {
    const gate = new Hold();
    const { store, calls } = recordingStore({ gate });
    const w = new JobWriteThrough(store, createLogger({ sink: () => {} }));
    const id = newJobId();
    w.insert(job(id), { quotaKind: "system" });
    w.update(id, { status: "llm" });
    await new Promise((r) => setTimeout(r, 20));
    expect(calls).toEqual(["insert"]);
    gate.open();
    await w.flush();
    expect(calls).toEqual(["insert", "update"]);
  });

  it("merges updates that queue behind a running write, later fields winning", async () => {
    const gate = new Hold();
    const { store, updates } = recordingStore({ gate });
    const w = new JobWriteThrough(store, createLogger({ sink: () => {} }));
    const id = newJobId();
    w.insert(job(id), { quotaKind: "system" });
    w.update(id, { status: "llm", progress: { stage: "llm" } });
    w.update(id, { status: "tts", title: "T" });
    w.update(id, { status: "ready", durationS: 7, artifactPrefix: `jobs/${id}` });
    gate.open();
    await w.flush(id);
    expect(updates).toEqual([
      { status: "ready", progress: { stage: "llm" }, title: "T", durationS: 7, artifactPrefix: `jobs/${id}` },
    ]);
  });

  it("logs job.persist_failed and keeps writing when a store call throws", async () => {
    const lines: string[] = [];
    const { store, calls } = recordingStore({ failUpdates: true });
    const w = new JobWriteThrough(store, createLogger({ sink: (l) => lines.push(l) }));
    const id = newJobId();
    w.insert(job(id), { quotaKind: "system" });
    w.update(id, { status: "llm" });
    await expect(w.flush()).resolves.toBeUndefined();
    expect(calls).toEqual(["insert", "update"]);
    const failed = lines
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .filter((l) => l.msg === "job.persist_failed");
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ jobId: id, op: "update", error: "db down" });
  });

  it("skips the insert when the store already has the row", async () => {
    const { store, calls } = recordingStore();
    const w = new JobWriteThrough(store, createLogger({ sink: () => {} }));
    const id = newJobId();
    w.insert(job(id), { quotaKind: "system" });
    await w.flush();
    w.insert(job(id), { quotaKind: "system" });
    await w.flush();
    expect(calls).toEqual(["insert"]);
  });
});

describe("write-through inside the container", () => {
  let rig: Rig;
  beforeEach(async () => {
    rig = await makeRig();
  });
  afterEach(() => rig.cleanup());

  it("ends with the full final row: status, cost, title, duration and artifact prefix", async () => {
    const b = await rig.boot();
    const id = (await b.post()).json.job!.id;
    const done = await b.finish(id);
    await b.c.orchestrator.drain();
    const row = await b.c.jobStore.get(id);
    expect(row).toMatchObject({ id, status: "ready", title: done.result?.name, artifactPrefix: `jobs/${id}` });
    expect(row?.progress).toBeUndefined();
    expect(row?.durationS).toBeGreaterThan(0);
    expect(row?.cost).toMatchObject({ llmProvider: expect.any(String) });
    expect(row?.cost).toHaveProperty("costUsd");
    expect(row?.cost).toHaveProperty("costCr");
    expect(await rig.rowCount(id)).toBe(1);
  });

  it("completes the job and logs job.persist_failed when every database update fails", async () => {
    const real: DbHandle = rig.db;
    const broken = new Proxy(real.db, {
      get(target, prop) {
        if (prop === "update") {
          return () => {
            throw new Error("update refused");
          };
        }
        return Reflect.get(target, prop);
      },
    });
    const b = await rig.boot({}, { db: { ...real, db: broken } as DbHandle });
    const id = (await b.post()).json.job!.id;
    expect((await b.finish(id)).status).toBe("ready");
    await b.c.orchestrator.drain();
    expect(b.logs.some((l) => l.includes("job.persist_failed") && l.includes("update refused"))).toBe(true);

    expect(await rig.rowCount(id)).toBe(1);
    expect((await b.c.jobStore.get(id))?.status).toBe("queued");
  });

  it("has the terminal row written as soon as close() resolves", async () => {
    const hold = new Hold();
    const base = await rig.boot();
    const b = await rig.boot({}, { llmFactory: holdLlm(base.c, hold) });
    const id = (await b.post()).json.job!.id;
    await until(() => hold.waiting > 0, "the llm call");
    b.c.orchestrator.cancel(id);
    await b.finish(id);
    await expect(b.c.close()).resolves.toEqual({ drained: true });
    expect((await b.c.jobStore.get(id))?.status).toBe("failed");
  });

  it("counts a just-submitted job against the daily quota", async () => {
    const hold = new Hold();
    const env = { QUOTA_DAILY: "3", ADMIN_USER_IDS: TEST_USER };
    const base = await rig.boot(env);
    const b = await rig.boot(env, { llmFactory: holdLlm(base.c, hold), maxConcurrent: 1, maxQueued: 5 });
    for (let i = 0; i < 3; i++) expect((await b.post()).status).toBe(202);
    const fourth = await b.post();
    expect(fourth.status).toBe(403);
    expect(fourth.json).toMatchObject({ error: { code: "INSUFFICIENT_CREDITS" } });
    hold.open();
  });

  it("answers 429 QUEUE_FULL when the job queue is full and leaks no reservation", async () => {
    const hold = new Hold();
    const env = { SPEND_CAP_USD_DAILY: "1", JOB_COST_RESERVE_USD: "0.05", ADMIN_USER_IDS: TEST_USER };
    const base = await rig.boot(env);
    const b = await rig.boot(env, { llmFactory: holdLlm(base.c, hold), maxConcurrent: 1, maxQueued: 1 });
    expect((await b.post()).status).toBe(202);
    expect((await b.post()).status).toBe(202);
    const third = await b.post();
    expect(third.status).toBe(429);
    expect(third.json).toMatchObject({ error: { code: "QUEUE_FULL" } });
    expect(await rig.reservations()).toBe(2);
    hold.open();
  });
});
