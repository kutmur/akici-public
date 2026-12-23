import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { FakeClock } from "../../../src/server/adapters/clock";
import { CreditOverflowError, InvalidCursorError } from "../../../src/core/ports/credit-admin";
import { PgCreditAdmin } from "../../../src/server/db/adapters/credit-admin";
import { PgQuotaService, QuotaCreditLedger } from "../../../src/server/db/adapters/quota";
import type { DbHandle } from "../../../src/server/db/client";
import { auditLog, creditBalances, quotaDebits } from "../../../src/server/db/schema";
import { describeDrivers, seedUser, type TestDb } from "./pg-factory";

let h: DbHandle;
const clock = new FakeClock(Date.parse("2026-12-06T10:00:00Z"));
const config = { daily: 3 };

describeDrivers("credit admin", (driver) => {
  let t: TestDb;
  beforeAll(async () => {
    t = await driver.create({ poolMax: 8 });
    h = t.handle;
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    await h.db.execute(sql`drop trigger if exists fail_audit on audit_log`);
    await h.db.delete(auditLog);
    await h.db.delete(quotaDebits);
    await h.db.delete(creditBalances);
    await h.db.execute(sql`delete from users`);
  });

  const admin = () => new PgCreditAdmin(h.db, config, clock);
  const ledger = () => new QuotaCreditLedger(new PgQuotaService(h.db, config, clock));

  it("grants once, adds to the balance, and writes an audit row", async () => {
    await seedUser(h.db, "ua");
    expect(await admin().grant("ua", 20, "boss")).toEqual({ before: 3, after: 23 });
    expect(await ledger().get("system", "ua")).toBe(23);
    const rows = await h.db.select().from(auditLog);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorId: "boss",
      action: "credits.grant",
      targetType: "user",
      targetId: "ua",
      meta: { add: 20, before: 3, after: 23 },
    });
  });

  it("follows the owner example: 3 +20 = 23, uses 5 = 18, next day 18, later 1 becomes 3", async () => {
    await seedUser(h.db, "ua");
    const l = ledger();
    await admin().grant("ua", 20, "boss");
    for (let i = 0; i < 5; i++) await l.debit(crypto.randomUUID(), "system", "ua");
    expect(await l.get("system", "ua")).toBe(18);
    clock.advance(24 * 3_600_000);
    expect(await l.get("system", "ua")).toBe(18);
    await h.db.update(creditBalances).set({ balance: 1 });
    clock.advance(24 * 3_600_000);
    expect(await l.get("system", "ua")).toBe(3);
    clock.advance(Date.parse("2026-12-06T10:00:00Z") - clock.now());
  });

  it("returns null and writes nothing for an unknown user", async () => {
    expect(await admin().grant("ghost", 5, "boss")).toBeNull();
    expect(await h.db.select().from(auditLog)).toHaveLength(0);
    expect(await h.db.select().from(creditBalances)).toHaveLength(0);
  });

  it("rolls the balance back when the audit insert fails", async () => {
    await seedUser(h.db, "ua");
    await admin().grant("ua", 2, "boss");
    await h.db.execute(sql`
      create or replace function fail_audit_fn() returns trigger as $$
      begin raise exception 'audit down'; end $$ language plpgsql`);
    await h.db.execute(
      sql`create trigger fail_audit before insert on audit_log for each row execute function fail_audit_fn()`,
    );
    await expect(admin().grant("ua", 50, "boss")).rejects.toBeTruthy();
    await h.db.execute(sql`drop trigger fail_audit on audit_log`);
    expect(await ledger().get("system", "ua")).toBe(5);
    expect(await h.db.select().from(auditLog)).toHaveLength(1);
  });

  it("concurrent grants all apply exactly once", async () => {
    await seedUser(h.db, "ua");
    await Promise.all(Array.from({ length: 10 }, () => admin().grant("ua", 10, "boss")));
    expect(await ledger().get("system", "ua")).toBe(3 + 100);
    expect(await h.db.select().from(auditLog)).toHaveLength(10);
  });

  it("two parallel grants that together exceed the cap let exactly one succeed", async () => {
    await seedUser(h.db, "ua");
    const results = await Promise.allSettled([
      admin().grant("ua", 60_000, "boss"),
      admin().grant("ua", 60_000, "boss"),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const failed = results.find((r) => r.status === "rejected");
    expect(failed?.status === "rejected" && failed.reason).toBeInstanceOf(CreditOverflowError);
    expect(await ledger().get("system", "ua")).toBe(3 + 60_000);
    expect(await h.db.select().from(auditLog)).toHaveLength(1);
  });

  it("rejects a malformed or old ISO cursor", async () => {
    await seedUser(h.db, "ua");
    for (const cursor of ["garbage", "2026-12-14T10:00:00.000Z|ua", "|ua", "123|"]) {
      await expect(admin().searchUsers("", { limit: 5, cursor })).rejects.toBeInstanceOf(InvalidCursorError);
    }
  });

  it("searches by exact id or email fragment and shows balances", async () => {
    await seedUser(h.db, "user_abc");
    await seedUser(h.db, "user_def");
    await h.db.execute(sql`update users set email = 'Ayse@Example.com' where id = 'user_abc'`);
    await h.db.execute(sql`update users set email = 'bob@example.com' where id = 'user_def'`);
    await admin().grant("user_abc", 7, "boss");
    const byId = await admin().searchUsers("user_def", { limit: 10 });
    expect(byId.items.map((u) => u.id)).toEqual(["user_def"]);
    expect(byId.items[0]?.balance).toBe(3);
    const byMail = await admin().searchUsers("ayse@", { limit: 10 });
    expect(byMail.items).toHaveLength(1);
    expect(byMail.items[0]).toMatchObject({ id: "user_abc", balance: 10, email: "Ayse@Example.com", bannedAt: null });
    expect((await admin().searchUsers("%", { limit: 10 })).items).toHaveLength(0);
    expect((await admin().searchUsers("_", { limit: 10 })).items).toHaveLength(0);
  });

  it("paginates with a cursor", async () => {
    for (const id of ["u1", "u2", "u3"]) await seedUser(h.db, id);
    const first = await admin().searchUsers("", { limit: 2 });
    expect(first.items).toHaveLength(2);
    expect(first.nextCursor).not.toBeNull();
    const second = await admin().searchUsers("", { limit: 2, cursor: first.nextCursor ?? undefined });
    expect(second.items).toHaveLength(1);
    expect(second.nextCursor).toBeNull();
    const all = [...first.items, ...second.items].map((u) => u.id).sort();
    expect(all).toEqual(["u1", "u2", "u3"]);
  });

  it("pages through users created in the same millisecond without skipping or repeating any", async () => {
    const ids = ["m1", "m2", "m3", "m4", "m5", "m6", "m7"];
    for (const id of ids) await seedUser(h.db, id);
    await h.db.execute(sql`update users set created_at = '2026-01-01T00:00:00.000100Z' where id in ('m1','m2','m3')`);
    await h.db.execute(sql`update users set created_at = '2026-01-01T00:00:00.000900Z' where id in ('m4','m5')`);
    await h.db.execute(sql`update users set created_at = '2026-01-01T00:00:00.000500Z' where id in ('m6','m7')`);
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 20; i++) {
      const page = await admin().searchUsers("", { limit: 2, cursor });
      seen.push(...page.items.map((u) => u.id));
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    expect(seen).toEqual(["m7", "m6", "m5", "m4", "m3", "m2", "m1"]);
  });

  it("treats %, _ and backslash in the search term literally", async () => {
    for (const id of ["e1", "e2", "e3", "e4"]) await seedUser(h.db, id);
    await h.db.execute(sql`update users set email = 'a%b@x.com' where id = 'e1'`);
    await h.db.execute(sql`update users set email = 'a_b@x.com' where id = 'e2'`);
    await h.db.execute(sql`update users set email = 'axb@x.com' where id = 'e3'`);
    await h.db.execute(sql.raw(`update users set email = 'a\\b@x.com' where id = 'e4'`));
    const ids = async (q: string) => (await admin().searchUsers(q, { limit: 10 })).items.map((u) => u.id);
    expect(await ids("a%b")).toEqual(["e1"]);
    expect(await ids("a_b")).toEqual(["e2"]);
    expect(await ids("a\\b")).toEqual(["e4"]);
    expect((await ids("a")).sort()).toEqual(["e1", "e2", "e3", "e4"]);
  });

  it("rejects a grant that would push the balance past the cap and changes nothing", async () => {
    await seedUser(h.db, "ua");
    await h.db.insert(creditBalances).values({ ownerId: "ua", balance: 99_990, lastTopupDay: "2026-12-06" });
    await expect(admin().grant("ua", 11, "boss")).rejects.toBeInstanceOf(CreditOverflowError);
    expect(await ledger().get("system", "ua")).toBe(99_990);
    expect(await h.db.select().from(auditLog)).toHaveLength(0);
    expect(await admin().grant("ua", 10, "boss")).toEqual({ before: 99_990, after: 100_000 });
    await seedUser(h.db, "ub");
    await expect(admin().grant("ub", 100_000, "boss")).rejects.toBeInstanceOf(CreditOverflowError);
    expect(
      await h.db
        .select()
        .from(creditBalances)
        .where(sql`owner_id = 'ub'`),
    ).toHaveLength(0);
  });

  it("a grant concurrent with debits on the same owner loses neither", async () => {
    await seedUser(h.db, "ua");
    const l = ledger();
    await Promise.all([
      admin().grant("ua", 20, "boss"),
      l.debit(crypto.randomUUID(), "system", "ua"),
      l.debit(crypto.randomUUID(), "system", "ua"),
      admin().grant("ua", 5, "boss"),
    ]);
    expect(await l.get("system", "ua")).toBe(3 + 25 - 2);
    expect(await h.db.select().from(auditLog)).toHaveLength(2);
  });
});
