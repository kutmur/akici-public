import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDb, type DbHandle } from "../../../src/server/db/client";
import { resolveMigrationsDir, runMigrations } from "../../../src/server/db/migrate";

let dir: string;
let handle: DbHandle;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mig0005-"));
});
afterEach(async () => {
  await handle?.close();
  rmSync(dir, { recursive: true, force: true });
});

function rowsOf(r: unknown): Array<Record<string, unknown>> {
  return (Array.isArray(r) ? r : (r as { rows: unknown[] }).rows) as Array<Record<string, unknown>>;
}

describe("migration 0005 quota seed", () => {
  it("seeds quota_usage with the same rows the old countToday counted", async () => {
    const full = resolveMigrationsDir();
    cpSync(full, dir, { recursive: true });
    const journalPath = join(dir, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: Array<{ tag: string }> };
    const upTo4 = {
      ...journal,
      entries: journal.entries.filter((e) => Number(e.tag.slice(0, 4)) < 5),
    };
    writeFileSync(journalPath, JSON.stringify(upTo4));

    handle = await createDb({ pgliteMemory: true, pgliteDir: "unused", poolMax: 1, ssl: false });
    await runMigrations(handle, dir);

    const db = handle.db;
    await db.execute(sql`insert into users (id) values ('ua'), ('ub')`);
    const job = (n: number, owner: string | null, status: string, kind: string, age: string, deleted = false) =>
      db.execute(sql`
        insert into jobs (id, slug, owner_id, status, prompt, quota_kind, created_at, deleted_at)
        values (
          ${`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`}::uuid,
          ${`slug${String(n).padStart(8, "0")}`},
          ${owner},
          ${status},
          'p',
          ${kind},
          now() - ${age}::interval,
          ${deleted ? sql`now()` : null}
        )`);
    await job(1, "ua", "ready", "system", "0 hours");
    await job(2, "ua", "queued", "system", "0 hours");
    await job(3, "ua", "failed", "system", "0 hours");
    await job(4, "ua", "ready", "cache", "0 hours");
    await job(5, "ua", "ready", "system", "3 days");
    await job(6, "ua", "ready", "system", "0 hours", true);
    await job(7, "ub", "ready", "system", "0 hours");
    await job(8, null, "ready", "system", "0 hours");
    await job(9, null, "ready", "system", "0 hours");
    await job(10, null, "failed", "system", "0 hours");

    await runMigrations(handle, full);

    const usage = rowsOf(await db.execute(sql`select owner_id, kind, used from quota_usage order by owner_id`));
    expect(usage.map((r) => [r.owner_id, r.kind, Number(r.used)])).toEqual([
      ["anonymous", "system", 2],
      ["ua", "system", 3],
      ["ub", "system", 1],
    ]);
    const debits = rowsOf(await db.execute(sql`select count(*)::int as n from quota_debits`));
    expect(Number(debits[0]?.n)).toBe(6);
  });
});

describe("migration 0006 credit balances seed", () => {
  it("seeds today's balances from quota_usage and ignores other days", async () => {
    const full = resolveMigrationsDir();
    cpSync(full, dir, { recursive: true });
    const journalPath = join(dir, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: Array<{ tag: string }> };
    writeFileSync(
      journalPath,
      JSON.stringify({ ...journal, entries: journal.entries.filter((e) => Number(e.tag.slice(0, 4)) < 6) }),
    );
    handle = await createDb({ pgliteMemory: true, pgliteDir: "unused", poolMax: 1, ssl: false });
    await runMigrations(handle, dir);
    const db = handle.db;
    const today = sql`((now() AT TIME ZONE 'Europe/Istanbul')::date)`;
    await db.execute(sql`insert into quota_usage (owner_id, kind, day, used) values
      ('ua', 'system', ${today}, 1), ('ub', 'system', ${today}, 3), ('uc', 'system', ${today}, 9),
      ('old', 'system', ${today} - 1, 2)`);

    await runMigrations(handle, full);

    const rows = rowsOf(
      await db.execute(sql`select owner_id, balance, last_topup_day from credit_balances order by owner_id`),
    );
    const day = rowsOf(await db.execute(sql`select to_char(${today}, 'YYYY-MM-DD') as d`))[0]?.d;
    expect(rows.map((r) => [r.owner_id, Number(r.balance), r.last_topup_day])).toEqual([
      ["ua", 2, day],
      ["ub", 0, day],
      ["uc", 0, day],
    ]);
  });
});
