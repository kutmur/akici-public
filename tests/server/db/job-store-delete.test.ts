import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import type { Job } from "../../../src/core/ports";
import type { JobInsertMeta } from "../../../src/core/ports/job-store";
import { PgAuditLog } from "../../../src/server/db/adapters/audit-log";
import { PgJobStore } from "../../../src/server/db/adapters/job-store";
import type { DbHandle } from "../../../src/server/db/client";
import { auditLog, jobs } from "../../../src/server/db/schema";
import { describeDrivers, seedUser, type TestDb } from "./pg-factory";

const T0 = Date.parse("2026-12-06T10:00:00Z");

describeDrivers("PgJobStore delete", (driver) => {
  let t: TestDb;
  let h: DbHandle;
  let store: PgJobStore;
  let audit: PgAuditLog;
  beforeAll(async () => {
    t = await driver.create();
    h = t.handle;
    store = new PgJobStore(h.db);
    audit = new PgAuditLog(h.db);
    await seedUser(h.db, "u1");
    await seedUser(h.db, "u2");
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    await h.db.delete(auditLog);
    await h.db.delete(jobs);
  });

  async function mk(o: { status?: Job["status"]; meta?: Partial<JobInsertMeta> } = {}): Promise<string> {
    const id = randomUUID();
    await store.insert(
      { id, input: { prompt: "Explain TCP", language: "auto" }, status: "queued", createdAt: T0, updatedAt: T0 },
      { quotaKind: "system", moderationStatus: "passed", ownerId: "u1", ...o.meta },
    );
    await h.db
      .update(jobs)
      .set({ status: o.status ?? "ready" })
      .where(eq(jobs.id, id));
    return id;
  }

  const entry = (id: string) => ({
    actorId: "boss",
    action: "job.delete",
    targetType: "job",
    targetId: id,
    meta: { ownerId: "u1" },
  });

  it("softDeleteAny deletes any owner's ready, failed or running job and writes the audit row once", async () => {
    const ready = await mk();
    const failed = await mk({ status: "failed" });
    const running = await mk({ status: "tts", meta: { ownerId: "u2" } });
    for (const id of [ready, failed, running]) {
      expect(await store.softDeleteAny(id, { audit: entry(id) })).toBe(true);
      expect((await store.get(id))?.deletedAt).not.toBeNull();
    }
    expect(await store.softDeleteAny(ready, { audit: entry(ready) })).toBe(false);
    const rows = (await audit.list({ limit: 10 })).items;
    expect(rows.map((r) => r.targetId).sort()).toEqual([ready, failed, running].sort());
    expect(rows[0]).toMatchObject({ actorId: "boss", action: "job.delete", targetType: "job" });
  });

  it("softDeleteAny of an unknown id is false and audits nothing", async () => {
    const id = randomUUID();
    expect(await store.softDeleteAny(id, { audit: entry(id) })).toBe(false);
    expect((await audit.list({ limit: 10 })).items).toEqual([]);
  });

  it("owner softDelete stays owner-scoped and terminal-only and audits on success", async () => {
    const id = await mk();
    const running = await mk({ status: "llm" });
    const owner = { actorId: "u1", action: "job.delete.owner", targetType: "job", targetId: id };
    expect(await store.softDelete(id, "u2", { audit: owner })).toBe(false);
    expect(await store.softDelete(running, "u1", { audit: owner })).toBe(false);
    expect((await audit.list({ limit: 10 })).items).toEqual([]);
    expect(await store.softDelete(id, "u1", { audit: owner })).toBe(true);
    expect((await audit.list({ limit: 10 })).items.map((r) => r.action)).toEqual(["job.delete.owner"]);
  });

  it("softDeleteCopies soft-deletes the whole cache copy tree once", async () => {
    const source = await mk();
    const child = await mk({ meta: { cacheSourceJobId: source, ownerId: "u2" } });
    const grandchild = await mk({ meta: { cacheSourceJobId: child } });
    const unrelated = await mk();
    expect((await store.softDeleteCopies(source)).sort()).toEqual([child, grandchild].sort());
    expect((await store.get(child))?.deletedAt).not.toBeNull();
    expect((await store.get(grandchild))?.deletedAt).not.toBeNull();
    expect((await store.get(source))?.deletedAt).toBeNull();
    expect((await store.get(unrelated))?.deletedAt).toBeNull();
    expect(await store.softDeleteCopies(source)).toEqual([]);
    expect((await store.listCopyIds(source)).sort()).toEqual([child, grandchild].sort());
  });
});
