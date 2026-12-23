import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Job } from "../../../src/core/ports";
import { CacheSourceDeletedError, type JobInsertMeta } from "../../../src/core/ports/job-store";
import { PgJobStore } from "../../../src/server/db/adapters/job-store";
import type { DbHandle } from "../../../src/server/db/client";
import { auditLog, jobs } from "../../../src/server/db/schema";
import { createTestDb } from "../../../src/server/db/testing";
import { seedUser } from "./pg-factory";

const T0 = Date.parse("2026-12-06T10:00:00Z");

describe("PgJobStore cache copy guard", () => {
  let h: DbHandle;
  let store: PgJobStore;
  beforeAll(async () => {
    h = await createTestDb();
    store = new PgJobStore(h.db);
    await seedUser(h.db, "u1");
    await seedUser(h.db, "u2");
  });
  afterAll(() => h.close());
  beforeEach(async () => {
    await h.db.delete(auditLog);
    await h.db.delete(jobs);
  });

  const job = (id: string): Job => ({
    id,
    input: { prompt: "Explain TCP", language: "tr" },
    status: "queued",
    createdAt: T0,
    updatedAt: T0,
  });

  async function mk(meta: Partial<JobInsertMeta> = {}): Promise<string> {
    const id = randomUUID();
    await store.insert(job(id), { quotaKind: "system", moderationStatus: "passed", ownerId: "u1", ...meta });
    await h.db.update(jobs).set({ status: "ready" }).where(eq(jobs.id, id));
    return id;
  }

  it("inserts a cache copy of a live source", async () => {
    const source = await mk();
    const copy = await mk({ cacheSourceJobId: source, ownerId: "u2", quotaKind: "cache" });
    expect((await store.get(copy))?.cacheSourceJobId).toBe(source);
    expect(await store.listCopyIds(source)).toEqual([copy]);
  });

  it("refuses a cache copy whose source was soft-deleted and creates no row", async () => {
    const source = await mk();
    expect(await store.softDeleteAny(source)).toBe(true);
    const copy = randomUUID();
    await expect(
      store.insert(job(copy), { quotaKind: "cache", ownerId: "u2", cacheSourceJobId: source }),
    ).rejects.toBeInstanceOf(CacheSourceDeletedError);
    expect(await store.get(copy)).toBeNull();
    expect(await store.listCopyIds(source)).toEqual([]);
  });

  it("refuses a cache copy whose source does not exist", async () => {
    const copy = randomUUID();
    await expect(
      store.insert(job(copy), { quotaKind: "cache", ownerId: "u2", cacheSourceJobId: randomUUID() }),
    ).rejects.toBeInstanceOf(CacheSourceDeletedError);
    expect(await store.get(copy)).toBeNull();
  });

  it("refuses a copy of a copy once the middle copy was swept with its source", async () => {
    const source = await mk();
    const child = await mk({ cacheSourceJobId: source, quotaKind: "cache" });
    expect(await store.softDeleteAny(source)).toBe(true);
    expect(await store.softDeleteCopies(source)).toEqual([child]);
    const grandchild = randomUUID();
    await expect(
      store.insert(job(grandchild), { quotaKind: "cache", ownerId: "u2", cacheSourceJobId: child }),
    ).rejects.toBeInstanceOf(CacheSourceDeletedError);
    expect(await store.get(grandchild)).toBeNull();
  });

  it("lists soft-deleted terminal rows for reconcile even without an artifact prefix", async () => {
    const live = await mk();
    const gone = await mk();
    const running = await mk();
    await h.db.update(jobs).set({ status: "tts" }).where(eq(jobs.id, running));
    for (const id of [gone, running]) expect(await store.softDeleteAny(id)).toBe(true);
    const ids = (await store.listForReconcile({ limit: 10 })).map((j) => j.id);
    expect(ids).toContain(gone);
    expect(ids).not.toContain(live);
    expect(ids).not.toContain(running);
  });
});
