import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import type { Job } from "../../../src/core/ports";
import type { JobInsertMeta } from "../../../src/core/ports/job-store";
import { PROMPT_VERSION } from "../../../src/core/prompt-hash";
import { PgJobStore, promptHash } from "../../../src/server/db/adapters/job-store";
import type { DbHandle } from "../../../src/server/db/client";
import { jobs } from "../../../src/server/db/schema";
import { eq, sql } from "drizzle-orm";
import { describeDrivers, seedUser, type TestDb } from "./pg-factory";

const T0 = Date.parse("2026-12-06T10:00:00Z");

describeDrivers("PgJobStore gallery", (driver) => {
  let t: TestDb;
  let h: DbHandle;
  let store: PgJobStore;
  beforeAll(async () => {
    t = await driver.create();
    h = t.handle;
    store = new PgJobStore(h.db);
    await seedUser(h.db, "u1");
    await seedUser(h.db, "u2");
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    await h.db.delete(jobs);
  });

  async function mk(
    o: {
      prompt?: string;
      title?: string;
      status?: Job["status"];
      at?: number;
      id?: string;
      meta?: Partial<JobInsertMeta>;
    } = {},
  ): Promise<string> {
    const id = o.id ?? randomUUID();
    const at = o.at ?? T0;
    await store.insert(
      {
        id,
        input: { prompt: o.prompt ?? "Explain TCP", language: "auto" },
        status: "queued",
        createdAt: at,
        updatedAt: at,
      },
      { quotaKind: "system", moderationStatus: "passed", ...o.meta },
    );
    await h.db
      .update(jobs)
      .set({ status: o.status ?? "ready", title: o.title ?? "Title" })
      .where(eq(jobs.id, id));
    return id;
  }

  it("insert defaults and explicit meta", async () => {
    const a = await mk();
    const got = await store.get(a);
    expect(got).toMatchObject({
      promptVersion: PROMPT_VERSION,
      visibility: "public",
      voice: "ece",
      hasUploads: false,
      cacheSourceJobId: null,
    });
    const b = await mk({
      meta: { voice: "kaan", promptVersion: "v9", visibility: "unlisted", quotaKind: "cache", cacheSourceJobId: a },
    });
    expect(await store.get(b)).toMatchObject({
      promptVersion: "v9",
      visibility: "unlisted",
      voice: "kaan",
      quotaKind: "cache",
      cacheSourceJobId: a,
    });
  });

  it("uploads force private", async () => {
    const a = await mk({ meta: { hasUploads: true, visibility: "public" } });
    expect(await store.get(a)).toMatchObject({ hasUploads: true, visibility: "private" });
  });

  it("getBySlug", async () => {
    const a = await mk();
    const slug = (await store.get(a))?.slug ?? "";
    expect((await store.getBySlug(slug))?.id).toBe(a);
    expect(await store.getBySlug("nope")).toBeNull();
  });

  it("listPublic filters and orders", async () => {
    const old = await mk({ at: T0, title: "old" });
    const nw = await mk({ at: T0 + 1000, title: "new" });
    await mk({ meta: { visibility: "unlisted" } });
    await mk({ meta: { moderationStatus: "pending" } });
    await mk({ status: "failed" });
    const gone = await mk({ meta: { ownerId: "u1" } });
    await store.softDelete(gone, "u1");
    const p = await store.listPublic({ limit: 10 });
    expect(p.items.map((j) => j.id)).toEqual([nw, old]);
    expect(p.nextCursor).toBeNull();
  });

  it("cursor round-trip with ties on created_at", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push(await mk({ at: T0 }));
    const newest = await mk({ at: T0 + 5000 });
    const expected = [newest, ...[...ids].sort().reverse()];
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 10; i++) {
      const p = await store.listPublic({ limit: 2, cursor });
      seen.push(...p.items.map((j) => j.id));
      if (!p.nextCursor) break;
      cursor = p.nextCursor;
    }
    expect(seen).toEqual(expected);
  });

  it("ignores a bad cursor and clamps the limit", async () => {
    for (let i = 0; i < 3; i++) await mk({ at: T0 + i });
    for (const bad of ["!!!", "abc", Buffer.from("x|y").toString("base64url")]) {
      expect((await store.listPublic({ limit: 10, cursor: bad })).items).toHaveLength(3);
    }
    expect((await store.listPublic({ limit: 0 })).items).toHaveLength(1);
    expect((await store.listPublic({ limit: 1000 })).items).toHaveLength(3);
  });

  it("q is a case-insensitive title match with wildcards escaped", async () => {
    const pct = await mk({ title: "100% Rust" });
    const und = await mk({ title: "snake_case" });
    await mk({ title: "plain text" });
    await mk({ title: "snakeXcase" });
    expect((await store.listPublic({ q: "  100% ", limit: 10 })).items.map((j) => j.id)).toEqual([pct]);
    expect((await store.listPublic({ q: "_case", limit: 10 })).items.map((j) => j.id)).toEqual([und]);
    expect((await store.listPublic({ q: "RUST", limit: 10 })).items.map((j) => j.id)).toEqual([pct]);
    expect((await store.listPublic({ q: "%", limit: 10 })).items).toHaveLength(1);
    expect((await store.listPublic({ q: "   ", limit: 10 })).items).toHaveLength(4);
    expect((await store.listPublic({ q: "x".repeat(500), limit: 10 })).items).toHaveLength(0);
  });

  it("listMine: own live jobs, any status or visibility, paged", async () => {
    const a = await mk({ at: T0, meta: { ownerId: "u1", visibility: "private" }, status: "failed" });
    const b = await mk({ at: T0 + 1000, meta: { ownerId: "u1" }, status: "tts" });
    await mk({ meta: { ownerId: "u2" } });
    const d = await mk({ at: T0 + 2000, meta: { ownerId: "u1" } });
    await store.softDelete(d, "u1");
    const p1 = await store.listMine("u1", { limit: 1 });
    expect(p1.items.map((j) => j.id)).toEqual([b]);
    const p2 = await store.listMine("u1", { limit: 1, cursor: p1.nextCursor ?? undefined });
    expect(p2.items.map((j) => j.id)).toEqual([a]);
    expect(p2.nextCursor).toBeNull();
  });

  it("listPublicIdsByOwner and listForReconcile", async () => {
    const a = await mk({ meta: { ownerId: "u1" } });
    const b = await mk({ meta: { ownerId: "u1", visibility: "unlisted" } });
    const c = await mk({ meta: { ownerId: "u1" } });
    await store.softDelete(c, "u1");
    await mk({ meta: { ownerId: "u2" } });
    expect(await store.listPublicIdsByOwner("u1")).toEqual([a]);
    await h.db.update(jobs).set({ artifactPrefix: sql`'jobs/' || ${jobs.id}::text` });
    const all = (await store.listForReconcile({ limit: 10 })).map((j) => j.id);
    expect(all).toHaveLength(4);
    expect(all).toContain(b);
    expect(all).toContain(c);
    expect([...all].sort()).toEqual(all);
    const rest = await store.listForReconcile({ after: all[1], limit: 10 });
    expect(rest.map((j) => j.id)).toEqual(all.slice(2));
  });

  it("markStoragePurged stamps only soft-deleted rows and drops them from listForReconcile", async () => {
    const live = await mk({ meta: { ownerId: "u1" } });
    const gone = await mk({ meta: { ownerId: "u1" } });
    const failed = await mk({ meta: { ownerId: "u1" }, status: "failed" });
    await store.softDelete(gone, "u1");
    await store.softDelete(failed, "u1");
    await h.db.update(jobs).set({ artifactPrefix: sql`'jobs/' || ${jobs.id}::text` });
    const before = (await store.listForReconcile({ limit: 10 })).map((j) => j.id).sort();
    expect(before).toEqual([live, gone, failed].sort());

    expect(await store.markStoragePurged(live)).toBe(false);
    expect(await store.markStoragePurged(gone)).toBe(true);
    const stamped = await h.db.select({ id: jobs.id, at: jobs.storagePurgedAt }).from(jobs);
    expect(stamped.find((r) => r.id === live)?.at).toBeNull();
    expect(stamped.find((r) => r.id === gone)?.at).toBeInstanceOf(Date);
    expect(stamped.find((r) => r.id === failed)?.at).toBeNull();

    const after = (await store.listForReconcile({ limit: 10 })).map((j) => j.id).sort();
    expect(after).toEqual([live, failed].sort());
  });

  it("listForReconcile keeps live ready rows with a prefix and skips live rows without one", async () => {
    const withPrefix = await mk();
    await mk();
    await h.db
      .update(jobs)
      .set({ artifactPrefix: `jobs/${withPrefix}` })
      .where(eq(jobs.id, withPrefix));
    expect((await store.listForReconcile({ limit: 10 })).map((j) => j.id)).toEqual([withPrefix]);
  });

  it("findCacheSource: any voice, public+passed+ready+live, newest", async () => {
    const hash = promptHash("Explain TCP");
    await mk({ at: T0, meta: { voice: "ece" } });
    const newest = await mk({ at: T0 + 1000, meta: { voice: "kaan" } });
    await mk({ at: T0 + 2000, meta: { visibility: "unlisted" } });
    await mk({ at: T0 + 3000, meta: { moderationStatus: "pending" } });
    await mk({ at: T0 + 4000, status: "failed" });
    expect((await store.findCacheSource(hash, PROMPT_VERSION))?.id).toBe(newest);
    expect(await store.findCacheSource(hash, "v1")).toBeNull();
    expect(await store.findCacheSource(promptHash("other"), PROMPT_VERSION)).toBeNull();
  });

  it("findReadyByPromptHash still matches on voice", async () => {
    const a = await mk({ meta: { voice: "kaan" } });
    const hash = promptHash("Explain TCP");
    expect((await store.findReadyByPromptHash(hash, PROMPT_VERSION, "kaan"))?.id).toBe(a);
    expect(await store.findReadyByPromptHash(hash, PROMPT_VERSION, "ece")).toBeNull();
  });

  it("softDelete: owner only, terminal only, once", async () => {
    const ready = await mk({ meta: { ownerId: "u1" } });
    const failed = await mk({ meta: { ownerId: "u1" }, status: "failed" });
    const running = await mk({ meta: { ownerId: "u1" }, status: "tts" });
    const queued = await mk({ meta: { ownerId: "u1" }, status: "queued" });
    expect(await store.softDelete(ready, "u2")).toBe(false);
    expect(await store.softDelete(running, "u1")).toBe(false);
    expect(await store.softDelete(queued, "u1")).toBe(false);
    expect(await store.softDelete(ready, "u1")).toBe(true);
    expect(await store.softDelete(ready, "u1")).toBe(false);
    expect(await store.softDelete(failed, "u1")).toBe(true);
    expect(await store.softDelete(randomUUID(), "u1")).toBe(false);
    expect((await store.get(ready))?.deletedAt).not.toBeNull();
    expect((await store.get(running))?.deletedAt).toBeNull();
  });

  it("setVisibility works on terminal rows and honors onlyIf", async () => {
    const a = await mk();
    expect(await store.setVisibility(a, "unlisted", { onlyIf: "private" })).toBe(false);
    expect((await store.get(a))?.visibility).toBe("public");
    expect(await store.setVisibility(a, "unlisted", { onlyIf: "public" })).toBe(true);
    expect(await store.setVisibility(a, "private")).toBe(true);
    expect((await store.get(a))?.visibility).toBe("private");
    expect(await store.setVisibility(randomUUID(), "private")).toBe(false);
  });

  it("setVisibility onlyIf race: exactly one concurrent caller wins", async () => {
    const a = await mk();
    const results = await Promise.all([
      store.setVisibility(a, "private", { onlyIf: "public" }),
      store.setVisibility(a, "unlisted", { onlyIf: "public" }),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it("setModeration works on terminal rows", async () => {
    const a = await mk({ meta: { moderationStatus: "pending" } });
    const at = new Date(T0 + 5000);
    expect(await store.setModeration(a, "flagged", at)).toBe(true);
    expect(await store.get(a)).toMatchObject({ moderationStatus: "flagged" });
    const row = (await h.db.select().from(jobs).where(eq(jobs.id, a)))[0];
    expect(row?.moderationCheckedAt?.getTime()).toBe(at.getTime());
    expect(await store.setModeration(randomUUID(), "passed", at)).toBe(false);
  });

  it("listForModerationSweep: ready+live+pending/unavailable, oldest check first, nulls first", async () => {
    const never = await mk({ at: T0, meta: { moderationStatus: "pending" } });
    const old = await mk({ at: T0 + 1, meta: { moderationStatus: "pending" } });
    const recent = await mk({ at: T0 + 2, meta: { moderationStatus: "pending" } });
    const unavail = await mk({ at: T0 + 3, meta: { moderationStatus: "pending" } });
    await store.setModeration(old, "unavailable", new Date(T0 + 100));
    await store.setModeration(recent, "pending", new Date(T0 + 200));
    await store.setModeration(unavail, "unavailable", new Date(T0 + 150));
    await mk({ meta: { moderationStatus: "passed" } });
    await mk({ meta: { moderationStatus: "flagged" } });
    await mk({ status: "failed", meta: { moderationStatus: "pending" } });
    await mk({ status: "tts", meta: { moderationStatus: "pending" } });
    const gone = await mk({ meta: { moderationStatus: "pending", ownerId: "u1" } });
    await store.softDelete(gone, "u1");
    const all = await store.listForModerationSweep(50);
    expect(all.map((j) => j.id)).toEqual([never, old, unavail, recent]);
    expect((await store.listForModerationSweep(2)).map((j) => j.id)).toEqual([never, old]);
  });
});
