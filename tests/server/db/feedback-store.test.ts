import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { PgFeedbackStore } from "../../../src/server/db/adapters/feedback-store";
import { PgJobStore } from "../../../src/server/db/adapters/job-store";
import type { DbHandle } from "../../../src/server/db/client";
import { feedback, jobs } from "../../../src/server/db/schema";
import { describeDrivers, seedUser, type TestDb } from "./pg-factory";

describeDrivers("PgFeedbackStore", (driver) => {
  let t: TestDb;
  let h: DbHandle;
  let jobStore: PgJobStore;
  let store: PgFeedbackStore;
  beforeAll(async () => {
    t = await driver.create();
    h = t.handle;
    jobStore = new PgJobStore(h.db);
    store = new PgFeedbackStore(h.db);
    await seedUser(h.db, "owner");
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    await h.db.delete(feedback);
    await h.db.delete(jobs);
  });

  async function mkJob(patch: Partial<typeof jobs.$inferInsert> = {}, voice: "ece" | "kaan" = "ece"): Promise<string> {
    const id = randomUUID();
    const now = Date.now();
    await jobStore.insert(
      { id, input: { prompt: "p", language: "auto" }, status: "ready", createdAt: now, updatedAt: now },
      { quotaKind: "system", ownerId: "owner", voice },
    );
    if (Object.keys(patch).length > 0) await h.db.update(jobs).set(patch).where(eq(jobs.id, id));
    return id;
  }

  it("get is null before any rating", async () => {
    const j = await mkJob();
    expect(await store.get(j, "u1")).toBeNull();
  });

  it("upsert creates then updates the same row", async () => {
    const j = await mkJob();
    const first = await store.upsert(j, "u1", { rating: 3, tags: ["clarity"], comment: "meh" });
    expect(first).toMatchObject({ rating: 3, tags: ["clarity"], comment: "meh" });
    await new Promise((r) => setTimeout(r, 15));
    const second = await store.upsert(j, "u1", { rating: 9, tags: [], comment: null });
    expect(second).toMatchObject({ rating: 9, tags: [], comment: null });
    expect(new Date(second.updatedAt).getTime()).toBeGreaterThan(new Date(first.updatedAt).getTime());
    const rows = await h.db.select().from(feedback).where(eq(feedback.jobId, j));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.createdAt.getTime()).toBeLessThan(rows[0]?.updatedAt.getTime() ?? 0);
    expect(await store.get(j, "u1")).toEqual(second);
    expect(await store.get(j, "u2")).toBeNull();
  });

  it("different users rate the same job independently", async () => {
    const j = await mkJob();
    await store.upsert(j, "u1", { rating: 2, tags: [], comment: null });
    await store.upsert(j, "u2", { rating: 8, tags: [], comment: null });
    expect((await store.get(j, "u1"))?.rating).toBe(2);
    expect((await store.get(j, "u2"))?.rating).toBe(8);
  });

  it("rejects ratings outside 0..10 at the database", async () => {
    const j = await mkJob();
    await expect(store.upsert(j, "u1", { rating: 11, tags: [], comment: null })).rejects.toThrow();
  });

  it("reportRows joins the job, coalesces the model from the cache source and skips deleted jobs", async () => {
    const src = await mkJob({ llmModel: "model-src" });
    const copy = await mkJob({ cacheSourceJobId: src, quotaKind: "cache", promptVersion: "pv9" }, "kaan");
    const own = await mkJob({ llmModel: "model-own", usedFallback: true, title: "Own" });
    const gone = await mkJob({ deletedAt: new Date() });
    await store.upsert(copy, "u1", { rating: 5, tags: ["voice"], comment: "c" });
    await store.upsert(own, "u1", { rating: 1, tags: [], comment: null });
    await store.upsert(gone, "u1", { rating: 0, tags: [], comment: null });
    const rows = await store.reportRows();
    expect(rows.map((r) => r.jobId)).toEqual([own, copy]);
    expect(rows[0]).toMatchObject({
      rating: 1,
      title: "Own",
      llmModel: "model-own",
      usedFallback: true,
      quotaKind: "system",
      voice: "ece",
    });
    expect(rows[1]).toMatchObject({
      rating: 5,
      tags: ["voice"],
      comment: "c",
      llmModel: "model-src",
      promptVersion: "pv9",
      quotaKind: "cache",
      voice: "kaan",
    });
    expect(rows[1]?.slug).toBeTruthy();
  });

  it("reportRows orders by rating asc then updatedAt desc and honours since", async () => {
    const a = await mkJob();
    const b = await mkJob();
    const c = await mkJob();
    await store.upsert(a, "u1", { rating: 4, tags: [], comment: null });
    await new Promise((r) => setTimeout(r, 15));
    await store.upsert(b, "u1", { rating: 4, tags: [], comment: null });
    await store.upsert(c, "u1", { rating: 2, tags: [], comment: null });
    expect((await store.reportRows()).map((r) => r.jobId)).toEqual([c, b, a]);
    const since = new Date(Date.now() + 60_000);
    expect(await store.reportRows({ since })).toEqual([]);
    expect(await store.reportRows({ since: new Date(0) })).toHaveLength(3);
  });

  it("reportRows filters since on updatedAt, not createdAt", async () => {
    const j = await mkJob();
    await store.upsert(j, "u1", { rating: 4, tags: [], comment: null });
    await h.db
      .update(feedback)
      .set({ createdAt: new Date("2020-01-01T00:00:00Z"), updatedAt: new Date("2026-06-01T00:00:00Z") })
      .where(eq(feedback.jobId, j));
    expect(await store.reportRows({ since: new Date("2026-05-01T00:00:00Z") })).toHaveLength(1);
    expect(await store.reportRows({ since: new Date("2026-07-01T00:00:00Z") })).toHaveLength(0);
  });

  it("reportRows flags ratings made by the job owner", async () => {
    const j = await mkJob();
    await seedUser(h.db, "other");
    await store.upsert(j, "owner", { rating: 10, tags: [], comment: null });
    await store.upsert(j, "other", { rating: 3, tags: [], comment: null });
    const rows = await store.reportRows();
    expect(rows.find((r) => r.rating === 10)?.raterIsOwner).toBe(true);
    expect(rows.find((r) => r.rating === 3)?.raterIsOwner).toBe(false);
  });
});
