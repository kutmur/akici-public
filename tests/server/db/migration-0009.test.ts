import { sql } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { describeDrivers, type TestDb } from "./pg-factory";

function rowsOf(r: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(r)) return r as Array<Record<string, unknown>>;
  if (typeof r === "object" && r !== null && "rows" in r && Array.isArray(r.rows)) {
    return r.rows as Array<Record<string, unknown>>;
  }
  throw new Error("unexpected query result");
}

interface JournalEntry {
  idx: number;
  when: number;
  tag: string;
}

const DRIZZLE = join(process.cwd(), "drizzle");

describe("0009_storage_purged_at journal and snapshot", () => {
  it("is journal entry 9, newer than 0008, and chains its snapshot to 0008", () => {
    const journal = JSON.parse(readFileSync(join(DRIZZLE, "meta", "_journal.json"), "utf8")) as {
      entries: JournalEntry[];
    };
    const prev = journal.entries.find((e) => e.tag === "0008_admin_reviewed_at");
    const entry = journal.entries.find((e) => e.tag === "0009_storage_purged_at");
    expect(prev).toBeDefined();
    expect(entry?.idx).toBe(9);
    expect(entry?.when ?? 0).toBeGreaterThan(prev?.when ?? Number.POSITIVE_INFINITY);
    const snap = (n: string): { id: string; prevId: string } =>
      JSON.parse(readFileSync(join(DRIZZLE, "meta", `${n}_snapshot.json`), "utf8")) as { id: string; prevId: string };
    expect(snap("0009").prevId).toBe(snap("0008").id);
    const ddl = readFileSync(join(DRIZZLE, "0009_storage_purged_at.sql"), "utf8");
    expect(ddl).toContain('ALTER TABLE "jobs" ADD COLUMN "storage_purged_at" timestamp with time zone');
  });
});

describeDrivers("0009_storage_purged_at migration", (driver) => {
  let t: TestDb | undefined;
  afterEach(async () => {
    await t?.close();
    t = undefined;
  });

  it("adds a nullable timestamptz jobs.storage_purged_at", async () => {
    t = await driver.create();
    const r = await t.handle.db.execute(
      sql`select data_type, is_nullable from information_schema.columns where table_schema = 'public' and table_name = 'jobs' and column_name = 'storage_purged_at'`,
    );
    expect(rowsOf(r)).toEqual([{ data_type: "timestamp with time zone", is_nullable: "YES" }]);
  });
});
