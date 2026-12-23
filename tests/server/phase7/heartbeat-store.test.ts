import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Job, JobStatus } from "../../../src/core/ports";
import { PgJobStore } from "../../../src/server/db/adapters/job-store";
import type { DbHandle } from "../../../src/server/db/client";
import { jobs } from "../../../src/server/db/schema";
import { describeDrivers, type TestDb } from "../db/pg-factory";

const T0 = Date.parse("2026-12-06T10:00:00Z");
const at = (offsetMs: number): Date => new Date(T0 + offsetMs);

describeDrivers("job heartbeat", (driver) => {
  let t: TestDb;
  let h: DbHandle;
  let store: PgJobStore;

  beforeAll(async () => {
    t = await driver.create();
    h = t.handle;
    store = new PgJobStore(h.db);
  });
  afterAll(async () => {
    await t.close();
  });

  const mk = (status: JobStatus, updatedMs: number): Job => ({
    id: randomUUID(),
    input: { prompt: "Explain TCP", language: "auto" },
    status,
    createdAt: T0 + updatedMs,
    updatedAt: T0 + updatedMs,
  });

  const beat = async (id: string): Promise<Date | null> => {
    const [row] = await h.db.select({ b: jobs.heartbeatAt }).from(jobs).where(eq(jobs.id, id));
    return row?.b ?? null;
  };

  it("sets heartbeat_at on insert for live jobs and leaves it null for terminal ones", async () => {
    const live = mk("queued", 0);
    const done = mk("failed", 0);
    await store.insert(live, { quotaKind: "system" });
    await store.insert(done, { quotaKind: "system" });
    expect((await beat(live.id))?.getTime()).toBe(T0);
    expect(await beat(done.id)).toBeNull();
  });

  it("touches every listed live job in one batch and skips terminal and unknown ids", async () => {
    const a = mk("llm", 0);
    const b = mk("queued", 0);
    const c = mk("tts", 0);
    const done = mk("ready", 0);
    for (const j of [a, b, c, done]) await store.insert(j, { quotaKind: "system" });
    const count = await store.heartbeat([a.id, b.id, done.id, randomUUID()], at(30_000));
    expect(count).toBe(2);
    expect((await beat(a.id))?.getTime()).toBe(T0 + 30_000);
    expect((await beat(b.id))?.getTime()).toBe(T0 + 30_000);
    expect((await beat(c.id))?.getTime()).toBe(T0);
    expect(await beat(done.id)).toBeNull();
    expect(await store.heartbeat([], at(0))).toBe(0);
  });

  it("lists only the ids another process claimed as interrupted", async () => {
    const claimed = mk("llm", 0);
    const live = mk("llm", 0);
    const failedOwn = mk("failed", 0);
    for (const j of [claimed, live, failedOwn]) await store.insert(j, { quotaKind: "system" });
    expect(await store.claimInterrupted(claimed.id, at(1_000))).toBe(true);
    const found = await store.claimedElsewhere([claimed.id, live.id, failedOwn.id, randomUUID()]);
    expect(found).toEqual([claimed.id]);
    expect(await store.claimedElsewhere([])).toEqual([]);
  });

  it("does not claim a running job whose heartbeat is fresh although updated_at is old", async () => {
    const j = mk("llm", 0);
    await store.insert(j, { quotaKind: "system" });
    await store.heartbeat([j.id], at(100_000));
    expect(await store.claimInterrupted(j.id, at(60_000))).toBe(false);
    expect((await store.get(j.id))?.status).toBe("llm");
    expect(await store.claimInterrupted(j.id, at(100_000))).toBe(true);
    const row = await store.get(j.id);
    expect(row?.status).toBe("failed");
    expect(row?.error?.code).toBe("INTERRUPTED");
  });

  it("a state update newer than the heartbeat also counts as liveness", async () => {
    const j = mk("llm", 0);
    await store.insert(j, { quotaKind: "system" });
    await store.update(j.id, { status: "tts", updatedAt: T0 + 90_000 });
    expect(await store.claimInterrupted(j.id, at(60_000))).toBe(false);
    expect(await store.claimInterrupted(j.id, at(90_000))).toBe(true);
  });

  it("does not claim a queued job with a fresh heartbeat and claims it once stale", async () => {
    const j = mk("queued", 0);
    await store.insert(j, { quotaKind: "system" });
    await store.heartbeat([j.id], at(100_000));
    expect(await store.claimQueued(j.id, at(60_000))).toBe(false);
    expect(await store.claimQueued(j.id, at(100_000))).toBe(true);
  });

  it("a row without any heartbeat falls back to updated_at", async () => {
    const j = mk("llm", 0);
    await store.insert(j, { quotaKind: "system" });
    await h.db.update(jobs).set({ heartbeatAt: null }).where(eq(jobs.id, j.id));
    expect(await store.claimInterrupted(j.id, at(-1))).toBe(false);
    expect(await store.claimInterrupted(j.id, at(0))).toBe(true);
  });
});
