import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { PgJobStore } from "../../../src/server/db/adapters/job-store";
import { PgReportStore } from "../../../src/server/db/adapters/report-store";
import type { DbHandle } from "../../../src/server/db/client";
import { jobs, reports, users } from "../../../src/server/db/schema";
import { describeDrivers, seedUser, type TestDb } from "./pg-factory";

describeDrivers("PgReportStore", (driver) => {
  let t: TestDb;
  let h: DbHandle;
  let jobStore: PgJobStore;
  let store: PgReportStore;
  beforeAll(async () => {
    t = await driver.create();
    h = t.handle;
    jobStore = new PgJobStore(h.db);
    store = new PgReportStore(h.db);
    await seedUser(h.db, "owner");
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    await h.db.delete(reports);
    await h.db.delete(jobs);
  });

  async function mkJob(title = "T"): Promise<string> {
    const id = randomUUID();
    const now = Date.now();
    await jobStore.insert(
      { id, input: { prompt: "p", language: "auto" }, status: "ready", createdAt: now, updatedAt: now },
      { quotaKind: "system", ownerId: "owner" },
    );
    await h.db.update(jobs).set({ title }).where(eq(jobs.id, id));
    return id;
  }

  async function at(jobId: string, reporter: string, iso: string): Promise<void> {
    await h.db
      .update(reports)
      .set({ createdAt: new Date(iso) })
      .where(eq(reports.jobId, jobId));
    void reporter;
  }

  it("privacyFlagged lists only open system pii reports; system reports dedupe per job", async () => {
    const a = await mkJob();
    const b = await mkJob();
    const c = await mkJob();
    expect(await store.create(a, "system:pii", "privacy", "auto")).toBe("created");
    expect(await store.create(a, "system:pii", "privacy", "auto")).toBe("duplicate");
    expect(await store.create(b, "system:controversial", "other")).toBe("created");
    expect(await store.create(b, "system:controversial", "other")).toBe("duplicate");
    expect(await store.create(b, "system", "offensive")).toBe("created");
    expect(await store.create(c, "u9", "privacy")).toBe("created");
    expect(await store.privacyFlagged([a, b, c])).toEqual([a]);
    expect(await store.privacyFlagged([])).toEqual([]);
    await store.resolve({ jobId: a }, "resolved", "admin");
    expect(await store.privacyFlagged([a])).toEqual([]);
  });

  it("create: one report per user per job", async () => {
    const j = await mkJob();
    expect(await store.create(j, "a", "spam")).toBe("created");
    expect(await store.create(j, "a", "other", "again")).toBe("duplicate");
    expect(await store.create(j, "b", "wrong")).toBe("created");
    expect(await store.create(await mkJob(), "a", "spam")).toBe("created");
  });

  it("create trims and caps the detail", async () => {
    const j = await mkJob();
    await store.create(j, "a", "other", `  ${"x".repeat(2000)}  `);
    await store.create(j, "b", "other", "   ");
    const rows = await h.db.select().from(reports).where(eq(reports.jobId, j));
    const byUser = new Map(rows.map((r) => [r.reporterId, r.detail]));
    expect(byUser.get("a")).toBe("x".repeat(1000));
    expect(byUser.get("b")).toBeNull();
  });

  it("create keeps one open report per reporter and resolve closes it", async () => {
    const j = await mkJob();
    const openReporters = async (): Promise<string[]> =>
      (
        await h.db
          .select()
          .from(reports)
          .where(and(eq(reports.jobId, j), eq(reports.status, "open")))
      )
        .map((r) => r.reporterId)
        .sort();
    expect(await openReporters()).toEqual([]);
    await store.create(j, "a", "spam");
    await store.create(j, "a", "spam");
    await store.create(j, "b", "spam");
    expect(await openReporters()).toEqual(["a", "b"]);
    const id = (await h.db.select().from(reports).where(eq(reports.reporterId, "a")))[0]?.id ?? 0;
    await store.resolve({ reportIds: [id] }, "dismissed", "admin");
    expect(await openReporters()).toEqual(["b"]);
  });

  it("listEligibleOpenReporters keeps only unbanned, old enough reporters that own a ready job", async () => {
    const j = await mkJob();
    const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const ownJob = async (owner: string, status: string, deleted = false): Promise<void> => {
      const id = randomUUID();
      const now = Date.now();
      await jobStore.insert(
        { id, input: { prompt: "p", language: "auto" }, status: "queued", createdAt: now, updatedAt: now },
        { quotaKind: "system", ownerId: owner },
      );
      await h.db
        .update(jobs)
        .set({ status, deletedAt: deleted ? new Date() : null })
        .where(eq(jobs.id, id));
    };
    for (const id of ["el-good", "el-young", "el-banned", "el-nojob", "el-failed", "el-deleted", "el-closed"]) {
      await h.db
        .insert(users)
        .values({ id, createdAt: id === "el-young" ? new Date() : old })
        .onConflictDoNothing();
    }
    await h.db.update(users).set({ bannedAt: new Date() }).where(eq(users.id, "el-banned"));
    for (const id of ["el-good", "el-young", "el-banned", "el-closed"]) await ownJob(id, "ready");
    await ownJob("el-failed", "failed");
    await ownJob("el-deleted", "ready", true);
    for (const id of ["el-good", "el-young", "el-banned", "el-nojob", "el-failed", "el-deleted", "el-closed"]) {
      await store.create(j, id, "spam");
    }
    await store.create(j, "system:pii", "privacy");
    const closed = (await h.db.select().from(reports).where(eq(reports.reporterId, "el-closed")))[0]?.id ?? 0;
    await store.resolve({ reportIds: [closed] }, "dismissed", "admin");
    expect(await store.listEligibleOpenReporters(j, { createdBefore: cutoff })).toEqual(["el-good"]);
    expect(await store.listEligibleOpenReporters(j, { createdBefore: new Date(Date.now() + 1000) })).toEqual([
      "el-good",
      "el-young",
    ]);
  });

  it("listOpen groups per job with reasons, newest first, with job fields", async () => {
    const j1 = await mkJob("One");
    const j2 = await mkJob("Two");
    await store.create(j1, "a", "spam");
    await store.create(j1, "b", "spam");
    await store.create(j1, "c", "wrong");
    await at(j1, "a", "2026-12-01T00:00:00.123456Z");
    await store.create(j2, "a", "privacy");
    await at(j2, "a", "2026-12-02T00:00:00Z");
    const page = await store.listOpen({ limit: 10 });
    expect(page.nextCursor).toBeNull();
    expect(page.items.map((g) => g.jobId)).toEqual([j2, j1]);
    expect(page.items[1]).toMatchObject({
      jobId: j1,
      reportCount: 3,
      title: "One",
      visibility: "public",
      moderationStatus: "pending",
      ownerId: "owner",
      latestAt: "2026-12-01T00:00:00.123Z",
    });
    expect([...(page.items[1]?.reasons ?? [])].sort()).toEqual(["spam", "wrong"]);
    expect(page.items[1]?.slug).toMatch(/^[0-9A-Za-z]{12}$/);
  });

  it("listOpen pages by cursor, tie-breaking on identical latest_at", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      const j = await mkJob();
      await store.create(j, "a", "spam");
      ids.push(j);
    }
    await h.db.update(reports).set({ createdAt: new Date("2026-12-01T00:00:00Z") });
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 10; i++) {
      const p = await store.listOpen({ limit: 2, cursor });
      seen.push(...p.items.map((g) => g.jobId));
      if (!p.nextCursor) break;
      cursor = p.nextCursor;
    }
    expect(seen).toEqual([...ids].sort().reverse());
    expect((await store.listOpen({ limit: 10, cursor: "garbage" })).items).toHaveLength(5);
  });

  it("listOpen excludes resolved reports", async () => {
    const j = await mkJob();
    await store.create(j, "a", "spam");
    await store.resolve({ jobId: j }, "resolved", "admin");
    expect((await store.listOpen({ limit: 10 })).items).toEqual([]);
  });

  it("resolve by ids and by job; only open rows change", async () => {
    const j = await mkJob();
    await store.create(j, "a", "spam");
    await store.create(j, "b", "spam");
    await store.create(j, "c", "spam");
    const rows = await h.db.select().from(reports).orderBy(reports.id);
    const first = rows[0]?.id ?? 0;
    expect(await store.resolve({ reportIds: [] }, "resolved", "admin")).toBe(0);
    expect(await store.resolve({ reportIds: [first] }, "dismissed", "admin")).toBe(1);
    expect(await store.resolve({ reportIds: [first] }, "resolved", "admin")).toBe(0);
    expect(await store.resolve({ jobId: j }, "resolved", "mod")).toBe(2);
    expect(await store.resolve({ jobId: j }, "resolved", "mod")).toBe(0);
    const after = await h.db.select().from(reports).orderBy(reports.id);
    expect(after[0]).toMatchObject({ status: "dismissed", resolvedBy: "admin" });
    expect(after[1]).toMatchObject({ status: "resolved", resolvedBy: "mod" });
    expect(after[1]?.resolvedAt).not.toBeNull();
  });
});
