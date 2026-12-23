import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { JobInsertMeta } from "../../../src/core/ports/job-store";
import { isSlug } from "../../../src/core/ports/job-store";
import { PgJobStore } from "../../../src/server/db/adapters/job-store";
import type { DbHandle } from "../../../src/server/db/client";
import { jobs } from "../../../src/server/db/schema";
import { eq } from "drizzle-orm";
import { describeDrivers, seedUser, type TestDb } from "./pg-factory";

const T0 = Date.parse("2026-12-06T10:00:00Z");

describe("isSlug", () => {
  it("accepts 9 to 12 base62 characters (legacy rows have 9) and nothing else", () => {
    for (const ok of ["a".repeat(9), "A1b2C3d4E", "a".repeat(10), "a".repeat(12)]) expect(isSlug(ok), ok).toBe(true);
    for (const bad of [
      "a".repeat(8),
      "a".repeat(13),
      "has-dash-12ch",
      "%00",
      "",
      "abc def ghi",
      "a".repeat(11) + "_",
    ]) {
      expect(isSlug(bad), bad).toBe(false);
    }
  });
});

describeDrivers("PgJobStore review fixes", (driver) => {
  let t: TestDb;
  let h: DbHandle;
  let store: PgJobStore;
  beforeAll(async () => {
    t = await driver.create();
    h = t.handle;
    store = new PgJobStore(h.db);
    await seedUser(h.db, "u1");
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    await h.db.delete(jobs);
  });

  async function mk(meta: Partial<JobInsertMeta> = {}, at = T0): Promise<string> {
    const id = randomUUID();
    await store.insert(
      { id, input: { prompt: "p", language: "auto" }, status: "queued", createdAt: at, updatedAt: at },
      { quotaKind: "system", ownerId: "u1", moderationStatus: "passed", ...meta },
    );
    await h.db.update(jobs).set({ status: "ready", title: "T" }).where(eq(jobs.id, id));
    return id;
  }
  const vis = async (id: string): Promise<string | undefined> => (await store.get(id))?.visibility;

  it("setVisibility never makes a row with uploads public", async () => {
    const id = await mk({ hasUploads: true });
    expect(await vis(id)).toBe("private");
    expect(await store.setVisibility(id, "public")).toBe(false);
    expect(await store.setVisibility(id, "public", { onlyIf: "private" })).toBe(false);
    expect(await vis(id)).toBe("private");

    expect(await store.setVisibility(id, "unlisted")).toBe(true);
    const plain = await mk();
    expect(await store.setVisibility(plain, "unlisted")).toBe(true);
    expect(await store.setVisibility(plain, "public")).toBe(true);
  });

  it("onlyUnreviewed skips a row an admin reviewed; markAdminReviewed stamps admin_reviewed_at", async () => {
    const id = await mk({ visibility: "public" });
    expect(await store.setVisibility(id, "unlisted", { onlyIf: "public", onlyUnreviewed: true })).toBe(true);
    expect(await store.setVisibility(id, "public")).toBe(true);
    const at = new Date(T0);
    expect(await store.markAdminReviewed(id, at)).toBe(true);
    const row = (await h.db.select({ r: jobs.adminReviewedAt }).from(jobs).where(eq(jobs.id, id)))[0];
    expect(row?.r?.toISOString()).toBe(at.toISOString());
    expect(await store.setVisibility(id, "unlisted", { onlyIf: "public", onlyUnreviewed: true })).toBe(false);
    expect(await vis(id)).toBe("public");
    expect(await store.setVisibility(id, "unlisted", { onlyIf: "public" })).toBe(true);
    expect(await store.markAdminReviewed(randomUUID(), at)).toBe(false);
  });

  it("setModeration onlyIf leaves a row an admin already settled alone", async () => {
    const id = await mk({ moderationStatus: "pending" });
    await store.setModeration(id, "passed", new Date(T0), { onlyIf: ["pending", "unavailable"] });
    expect((await store.get(id))?.moderationStatus).toBe("passed");

    expect(await store.setModeration(id, "flagged", new Date(T0), { onlyIf: ["pending", "unavailable"] })).toBe(false);
    expect((await store.get(id))?.moderationStatus).toBe("passed");

    expect(await store.setModeration(id, "flagged", new Date(T0))).toBe(true);
  });

  it("unlistCopies unlists public copies transitively and leaves everything else alone", async () => {
    const source = await mk();
    const copy1 = await mk({ cacheSourceJobId: source, voice: "kaan" });
    const copy2 = await mk({ cacheSourceJobId: source, voice: "emre" });
    const grandchild = await mk({ cacheSourceJobId: copy1, voice: "deniz" });
    const privateCopy = await mk({ cacheSourceJobId: source, visibility: "private" });
    const unrelated = await mk();
    const otherCopy = await mk({ cacheSourceJobId: unrelated });
    expect(await store.unlistCopies(source)).toBe(3);
    for (const id of [copy1, copy2, grandchild]) expect(await vis(id), id).toBe("unlisted");
    expect(await vis(privateCopy)).toBe("private");
    expect(await vis(source)).toBe("public");
    expect(await vis(unrelated)).toBe("public");
    expect(await vis(otherCopy)).toBe("public");
    expect(await store.unlistCopies(source)).toBe(0);
    expect(await store.unlistCopies(randomUUID())).toBe(0);
  });

  it("paging with now() microsecond timestamps never skips or repeats a row", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) {
      const id = randomUUID();

      await h.db
        .execute(sql`insert into jobs (id, slug, owner_id, status, prompt, quota_kind, moderation_status, visibility, title)
        values (${id}::uuid, ${`slug${String(i).padStart(8, "0")}`}, 'u1', 'ready', 'p', 'system', 'passed', 'public', 'T')`);
      ids.push(id);
    }
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10; page++) {
      const p = await store.listPublic({ limit: 2, cursor });
      seen.push(...p.items.map((j) => j.id));
      if (!p.nextCursor) break;
      cursor = p.nextCursor;
    }
    expect(seen).toHaveLength(7);
    expect(new Set(seen)).toEqual(new Set(ids));

    const first = await store.listPublic({ limit: 1 });
    const text = Buffer.from(first.nextCursor ?? "", "base64url").toString("utf8");
    expect(text).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z\|/);
  });

  it("ignores cursors with out-of-range dates and strips control characters from q", async () => {
    await mk();
    const enc = (s: string): string => Buffer.from(`${s}|${randomUUID()}`, "utf8").toString("base64url");
    for (const bad of [
      "0000-01-01T00:00:00.000000Z",
      "1999-12-31T23:59:59.000000Z",
      "2101-01-01T00:00:00.000000Z",
      "9999-12-31T00:00:00.000000Z",
    ]) {
      expect((await store.listPublic({ limit: 5, cursor: enc(bad) })).items, bad).toHaveLength(1);
    }
    expect((await store.listPublic({ limit: 5, q: "T\u0000\u0001" })).items).toHaveLength(1);
    expect((await store.listPublic({ limit: 5, q: "\u0000" })).items).toHaveLength(1);
  });
});
