import { sql } from "drizzle-orm";
import { afterEach, expect, it } from "vitest";
import { PgUserStore } from "../../../src/server/db/adapters/users";
import type { DbHandle } from "../../../src/server/db/client";
import { runContractMigrations, runMigrations } from "../../../src/server/db/migrate";
import { describeDrivers, type TestDb } from "./pg-factory";

function rowsOf(r: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(r)) return r as Array<Record<string, unknown>>;
  if (typeof r === "object" && r !== null && "rows" in r && Array.isArray(r.rows)) {
    return r.rows as Array<Record<string, unknown>>;
  }
  throw new Error("unexpected query result");
}

async function hasTable(h: DbHandle, name: string): Promise<boolean> {
  const r = await h.db.execute(
    sql`select 1 from information_schema.tables where table_schema = 'public' and table_name = ${name}`,
  );
  return rowsOf(r).length > 0;
}

async function hasColumn(h: DbHandle, table: string, column: string): Promise<boolean> {
  const r = await h.db.execute(
    sql`select 1 from information_schema.columns where table_schema = 'public' and table_name = ${table} and column_name = ${column}`,
  );
  return rowsOf(r).length > 0;
}

describeDrivers("invites contract migration", (driver) => {
  let t: TestDb | undefined;
  afterEach(async () => {
    await t?.close();
    t = undefined;
  });

  it("the release-phase migrations keep the invite objects so the previous release keeps working", async () => {
    t = await driver.create({ expandOnly: true });
    const h = t.handle;
    expect(await hasTable(h, "invites")).toBe(true);
    expect(await hasColumn(h, "users", "invite_redeemed_at")).toBe(true);
    await h.db.execute(sql`insert into users (id, invite_redeemed_at) values ('legacy', now())`);
    await h.db.execute(sql`select id, invite_redeemed_at from users`);
    const store = new PgUserStore(h.db);
    expect((await store.upsertFromAuth({ id: "fresh", email: "f@x.io" })).id).toBe("fresh");
    expect((await store.get("legacy"))?.id).toBe("legacy");
  });

  it("the contract migration drops the invites table and column, keeps the users, and is idempotent", async () => {
    t = await driver.create({ expandOnly: true });
    const h = t.handle;
    await h.db.execute(sql`insert into invites (code, max_uses) values ('AKICI-AAAA-BBBB', 1)`);
    await h.db.execute(sql`insert into users (id, email, invite_redeemed_at) values ('kept', 'k@x.io', now())`);
    await runContractMigrations(h);
    expect(await hasTable(h, "invites")).toBe(false);
    expect(await hasColumn(h, "users", "invite_redeemed_at")).toBe(false);
    const store = new PgUserStore(h.db);
    expect(await store.get("kept")).toMatchObject({ id: "kept", email: "k@x.io" });
    await runContractMigrations(h);
    await runMigrations(h);
    expect(await hasTable(h, "invites")).toBe(false);
    expect((await store.upsertFromAuth({ id: "after", email: null })).id).toBe("after");
  });

  it("a fully migrated database has no invite objects", async () => {
    t = await driver.create();
    expect(await hasTable(t.handle, "invites")).toBe(false);
    expect(await hasColumn(t.handle, "users", "invite_redeemed_at")).toBe(false);
  });
});
