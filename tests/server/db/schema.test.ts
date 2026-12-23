import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createDb, type DbHandle } from "../../../src/server/db/client";
import { resolveMigrationsDir, runAllMigrations } from "../../../src/server/db/migrate";
import { jobs } from "../../../src/server/db/schema";

let h: DbHandle;

beforeAll(async () => {
  h = await createDb({ pgliteMemory: true, pgliteDir: "unused", poolMax: 1, ssl: false });
  await runAllMigrations(h);
});
afterAll(async () => {
  await h.close();
});

async function rows<T>(query: ReturnType<typeof sql>): Promise<T[]> {
  const r: unknown = await h.db.execute(query);
  if (typeof r === "object" && r !== null && "rows" in r && Array.isArray(r.rows)) return r.rows as T[];
  throw new Error("unexpected query result");
}

async function names(query: ReturnType<typeof sql>): Promise<string[]> {
  return (await rows<{ name: string }>(query)).map((x) => x.name);
}

describe("db schema", () => {
  it("uses the pglite driver without a DATABASE_URL", () => {
    expect(h.driver).toBe("pglite");
    expect(resolveMigrationsDir()).toMatch(/drizzle$/);
  });

  it("creates every table", async () => {
    const t = await names(sql`select table_name as name from information_schema.tables where table_schema = 'public'`);
    for (const n of ["users", "jobs", "spend_daily", "spend_reservations", "reports", "feedback"]) {
      expect(t).toContain(n);
    }
  });

  it("creates the indexes, including the partial prompt-cache index", async () => {
    const idx = await names(sql`select indexname as name from pg_indexes where tablename = 'jobs'`);
    expect(idx).toEqual(
      expect.arrayContaining([
        "jobs_owner_created_idx",
        "jobs_prompt_cache_idx",
        "jobs_visibility_created_idx",
        "jobs_status_idx",
      ]),
    );
    const def = await rows<{ def: string }>(
      sql`select indexdef as def from pg_indexes where indexname = 'jobs_prompt_cache_idx'`,
    );
    const d = def[0]?.def ?? "";
    expect(d).toContain("prompt_norm_hash");
    expect(d).toMatch(/WHERE/);
    expect(d).toContain("'ready'");
  });

  it("migration 0003 adds the nullable accepted_terms_at column", async () => {
    const col = await rows<{ nullable: string; type: string }>(
      sql`select is_nullable as nullable, data_type as type from information_schema.columns where table_name = 'users' and column_name = 'accepted_terms_at'`,
    );
    expect(col).toEqual([{ nullable: "YES", type: "timestamp with time zone" }]);
  });

  it("migration 0002 adds the nullable heartbeat column and the partial heartbeat index", async () => {
    const col = await rows<{ nullable: string; type: string }>(
      sql`select is_nullable as nullable, data_type as type from information_schema.columns where table_name = 'jobs' and column_name = 'heartbeat_at'`,
    );
    expect(col).toEqual([{ nullable: "YES", type: "timestamp with time zone" }]);
    const def =
      (
        await rows<{ def: string }>(sql`select indexdef as def from pg_indexes where indexname = 'jobs_heartbeat_idx'`)
      )[0]?.def ?? "";
    expect(def).toContain("heartbeat_at");
    expect(def).toContain("'failed'");
  });

  it("migration 0001 adds report/moderation columns and the gallery, sweep and open-report indexes", async () => {
    const cols = async (table: string) =>
      names(sql`select column_name as name from information_schema.columns where table_name = ${table}`);
    expect(await cols("reports")).toEqual(expect.arrayContaining(["detail", "status", "resolved_by"]));
    expect(await cols("jobs")).toContain("moderation_checked_at");
    const def = async (name: string) =>
      (await rows<{ def: string }>(sql`select indexdef as def from pg_indexes where indexname = ${name}`))[0]?.def ??
      "";
    const gallery = await def("jobs_gallery_idx");
    expect(gallery).toContain("created_at DESC");
    expect(gallery).toContain("'public'");
    expect(gallery).toContain("deleted_at IS NULL");
    const sweep = await def("jobs_moderation_sweep_idx");
    expect(sweep).toContain("'unavailable'");
    expect(sweep).toContain("'ready'");
    expect(await def("reports_open_job_idx")).toContain("'open'");
    const d = await rows<{ d: string }>(
      sql`select column_default as d from information_schema.columns where table_name = 'reports' and column_name = 'status'`,
    );
    expect(d[0]?.d).toContain("open");
  });

  it("inserts and selects a job with defaults", async () => {
    const id = randomUUID();
    await h.db.insert(jobs).values({ id, slug: "abc123", status: "queued", prompt: "p", quotaKind: "system" });
    const rows = await h.db.select().from(jobs);
    const row = rows.find((r) => r.id === id);
    expect(row?.voice).toBe("ece");
    expect(row?.promptVersion).toBe("v1");
    expect(row?.visibility).toBe("public");
    expect(row?.moderationStatus).toBe("pending");
    expect(row?.usedFallback).toBe(false);
    expect(Number(row?.costUsd)).toBe(0);
  });

  it("rejects a duplicate slug and an out-of-range feedback rating", async () => {
    await expect(
      h.db
        .insert(jobs)
        .values({ id: randomUUID(), slug: "abc123", status: "queued", prompt: "p", quotaKind: "system" }),
    ).rejects.toThrow();
    await expect(
      h.db.execute(sql`insert into feedback (job_id, owner_id, rating) values (${randomUUID()}, 'u', 11)`),
    ).rejects.toThrow();
  });
});
