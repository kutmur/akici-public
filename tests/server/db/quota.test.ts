import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { InsufficientCreditsError } from "../../../src/core/ports/credit-ledger";
import { FakeClock } from "../../../src/server/adapters/clock";
import { PgQuotaService, QuotaCreditLedger } from "../../../src/server/db/adapters/quota";
import type { DbHandle } from "../../../src/server/db/client";
import { creditBalances, quotaDebits } from "../../../src/server/db/schema";
import { describeDrivers, seedUser, type TestDb } from "./pg-factory";

let h: DbHandle;
const clock = new FakeClock(Date.parse("2026-12-06T10:00:00Z"));
const config = { daily: 3 };

describeDrivers("quota", (driver) => {
  let t: TestDb;
  beforeAll(async () => {
    t = await driver.create({ poolMax: 16 });
    h = t.handle;
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    clock.advance(Date.parse("2026-12-06T10:00:00Z") - clock.now());
    await h.db.delete(quotaDebits);
    await h.db.delete(creditBalances);
  });

  const service = () => new PgQuotaService(h.db, config, clock);
  const mk = () => new QuotaCreditLedger(service());
  const id = (): string => randomUUID();

  describe("PgQuotaService", () => {
    it("reports balance, daily and the next Istanbul midnight", async () => {
      const l = mk();
      await l.debit(id(), "system", "ua");
      expect(await service().remaining({ kind: "system", ownerId: "ua" })).toEqual({
        balance: 2,
        daily: 3,
        resetsAt: "2026-12-06T21:00:00.000Z",
      });
      expect(await service().remaining({ kind: "system", ownerId: "ub" })).toMatchObject({ balance: 3 });
    });
  });

  describe("QuotaCreditLedger", () => {
    it("gives each owner their own limit", async () => {
      await seedUser(h.db, "ua");
      await seedUser(h.db, "ub");
      const l = mk();
      for (let i = 0; i < 3; i++) await l.debit(id(), "system", "ua");
      expect(await l.get("system", "ua")).toBe(0);
      expect(await l.get("system", "ub")).toBe(3);
      expect(await l.get("system")).toBe(3);
      await expect(l.debit(id(), "system", "ua")).rejects.toBeInstanceOf(InsufficientCreditsError);
      expect(await l.get("system", "ua")).toBe(0);
      expect(await l.debit(id())).toBe(2);
    });

    it("accepts 3 debits at limit 3 and throws on the 4th", async () => {
      const l = mk();
      expect(await l.get()).toBe(3);
      for (const expected of [2, 1, 0]) expect(await l.debit(id())).toBe(expected);
      expect(await l.get()).toBe(0);
      await expect(l.debit(id())).rejects.toBeInstanceOf(InsufficientCreditsError);
    });

    it("never lets the stored balance go below zero after a rejected debit", async () => {
      const l = mk();
      for (let i = 0; i < 5; i++) await l.debit(id()).catch(() => undefined);
      const rows = await h.db.select().from(creditBalances);
      expect(rows.map((r) => r.balance)).toEqual([0]);
      expect(await h.db.select().from(quotaDebits)).toHaveLength(3);
    });

    it("debiting the same job twice counts once", async () => {
      const l = mk();
      const job = id();
      await l.debit(job);
      await l.debit(job);
      expect(await l.get()).toBe(2);
    });

    it("a refund frees exactly one slot and is idempotent", async () => {
      const l = mk();
      const ids = [id(), id(), id()];
      for (const j of ids) await l.debit(j);
      expect(await l.get()).toBe(0);
      expect(await l.refund(ids[1]!)).toBe(1);
      expect(await l.refund(ids[1]!)).toBe(1);
      expect(await l.get()).toBe(1);
      expect(await l.debit(id())).toBe(0);
    });

    it("two concurrent refunds of the same job add exactly one slot", async () => {
      const l = mk();
      const ids = [id(), id()];
      for (const j of ids) await l.debit(j);
      expect(await l.get()).toBe(1);
      await Promise.all([l.refund(ids[0]!), l.refund(ids[0]!)]);
      expect(await l.get()).toBe(2);
      expect(await h.db.select().from(quotaDebits)).toHaveLength(1);
    });

    it("refund then re-debit of the same job id charges exactly one slot", async () => {
      const l = mk();
      const job = id();
      await l.debit(job);
      await l.refund(job);
      expect(await l.get()).toBe(3);
      expect(await l.debit(job)).toBe(2);
      expect(await l.debit(job)).toBe(2);
      expect(await l.get()).toBe(2);
      expect(await h.db.select().from(quotaDebits)).toHaveLength(1);
    });

    it("refund of an unknown job changes nothing", async () => {
      const l = mk();
      await l.debit(id());
      expect(await l.refund("unknown")).toBe(2);
    });

    it("a refund of a previous-day debit after the next top-up creates no extra credit and stays idempotent", async () => {
      const l = mk();
      const job = id();
      await l.debit(job);
      clock.advance(Date.parse("2026-12-06T21:00:00Z") - clock.now());
      expect(await l.get()).toBe(3);
      expect(await l.refund(job)).toBe(3);
      expect(await l.get()).toBe(3);
      expect(await l.refund(job)).toBe(3);
      expect(await h.db.select().from(quotaDebits)).toHaveLength(0);
    });

    it("a previous-day refund is skipped when the balance is already above daily from a grant", async () => {
      const l = mk();
      await h.db.insert(creditBalances).values({ ownerId: "rich", balance: 23, lastTopupDay: "2026-12-06" });
      const job = id();
      await l.debit(job, "system", "rich");
      expect(await l.get("system", "rich")).toBe(22);
      clock.advance(Date.parse("2026-12-06T21:00:00Z") - clock.now());
      expect(await l.refund(job, "system", "rich")).toBe(22);
      expect(await l.get("system", "rich")).toBe(22);
    });

    it("a previous-day refund after a stale row also tops up to daily without adding extra", async () => {
      const l = mk();
      const job = id();
      await l.debit(job);
      clock.advance(Date.parse("2026-12-07T21:00:00Z") - clock.now());
      await l.refund(job);
      expect(await l.get()).toBe(3);
      expect(await h.db.select().from(creditBalances)).toMatchObject([{ balance: 3, lastTopupDay: "2026-12-08" }]);
    });

    it("a same-day refund always adds one, even above the daily amount", async () => {
      const l = mk();
      await h.db.insert(creditBalances).values({ ownerId: "rich", balance: 23, lastTopupDay: "2026-12-06" });
      const job = id();
      await l.debit(job, "system", "rich");
      await h.db.update(creditBalances).set({ balance: 30 });
      await l.refund(job);
      expect(await l.get("system", "rich")).toBe(31);
    });

    it("tops up only to the daily amount, never stacks and keeps balances above it", async () => {
      const l = mk();
      const midnight = (day: number): number => Date.parse(`2026-12-${String(day).padStart(2, "0")}T21:00:00Z`);
      for (let i = 0; i < 2; i++) await l.debit(id(), "system", "low");
      expect(await l.get("system", "low")).toBe(1);
      clock.advance(midnight(6) - clock.now());
      expect(await l.get("system", "low")).toBe(3);
      clock.advance(midnight(7) - clock.now());
      clock.advance(midnight(8) - clock.now());
      expect(await l.get("system", "low")).toBe(3);
      expect(await l.debit(id(), "system", "low")).toBe(2);

      await h.db.insert(creditBalances).values({ ownerId: "rich", balance: 23, lastTopupDay: "2026-12-06" });
      for (let i = 0; i < 5; i++) await l.debit(id(), "system", "rich");
      expect(await l.get("system", "rich")).toBe(18);
      clock.advance(midnight(9) - clock.now());
      expect(await l.get("system", "rich")).toBe(18);
      expect(await l.debit(id(), "system", "rich")).toBe(17);
      clock.advance(midnight(10) - clock.now());
      expect(await l.get("system", "rich")).toBe(17);

      await h.db.update(creditBalances).set({ balance: 1, lastTopupDay: "2026-12-11" });
      expect(await l.get("system", "rich")).toBe(1);
      clock.advance(midnight(11) - clock.now());
      expect(await l.get("system", "rich")).toBe(3);
      expect(await l.debit(id(), "system", "rich")).toBe(2);
    });

    it("a stale top-up day is persisted atomically with the debit", async () => {
      const l = mk();
      await h.db.insert(creditBalances).values({ ownerId: "stale", balance: 0, lastTopupDay: "2026-12-05" });
      expect(await l.debit(id(), "system", "stale")).toBe(2);
      const row = (await h.db.select().from(creditBalances)).find((r) => r.ownerId === "stale");
      expect(row).toMatchObject({ balance: 2, lastTopupDay: "2026-12-06" });
    });

    it("resets on the next Istanbul day", async () => {
      const l = mk();
      for (let i = 0; i < 3; i++) await l.debit(id());
      expect(await l.get()).toBe(0);
      clock.advance(Date.parse("2026-12-06T21:00:00Z") - clock.now());
      expect(await l.get()).toBe(3);
      expect(await l.debit(id())).toBe(2);
    });

    it("resets to the daily 3 exactly at Istanbul midnight, not a millisecond before and not at UTC midnight", async () => {
      const l = mk();
      for (let i = 0; i < 3; i++) await l.debit(id(), "system", "edge");
      await expect(l.debit(id(), "system", "edge")).rejects.toBeInstanceOf(InsufficientCreditsError);
      clock.advance(Date.parse("2026-12-06T20:59:59.999Z") - clock.now());
      expect(await l.get("system", "edge")).toBe(0);
      await expect(l.debit(id(), "system", "edge")).rejects.toBeInstanceOf(InsufficientCreditsError);
      clock.advance(Date.parse("2026-12-06T21:00:00.000Z") - clock.now());
      expect(await l.get("system", "edge")).toBe(3);
      expect(await service().remaining({ kind: "system", ownerId: "edge" })).toMatchObject({
        balance: 3,
        resetsAt: "2026-12-07T21:00:00.000Z",
      });
      for (let i = 0; i < 3; i++) await l.debit(id(), "system", "edge");
      clock.advance(Date.parse("2026-12-07T00:00:00.000Z") - clock.now());
      expect(await l.get("system", "edge")).toBe(0);
      await expect(l.debit(id(), "system", "edge")).rejects.toBeInstanceOf(InsufficientCreditsError);
    });

    it("a balance above 3 is not reduced at Istanbul midnight", async () => {
      const l = mk();
      await h.db.insert(creditBalances).values({ ownerId: "granted", balance: 5, lastTopupDay: "2026-12-06" });
      expect(await l.debit(id(), "system", "granted")).toBe(4);
      clock.advance(Date.parse("2026-12-06T21:00:00.000Z") - clock.now());
      expect(await l.get("system", "granted")).toBe(4);
      expect(await l.debit(id(), "system", "granted")).toBe(3);
      clock.advance(Date.parse("2026-12-07T21:00:00.000Z") - clock.now());
      expect(await l.get("system", "granted")).toBe(3);
      expect(await l.debit(id(), "system", "granted")).toBe(2);
    });

    it("parallel debits across independent ledgers never exceed the limit", async () => {
      await seedUser(h.db, "race");
      const ledgers = Array.from({ length: 8 }, () => mk());
      const attempts = Array.from({ length: 40 }, (_, i) =>
        ledgers[i % ledgers.length]!.debit(id(), "system", "race").then(
          () => "ok" as const,
          (e: unknown) => (e instanceof InsufficientCreditsError ? ("full" as const) : Promise.reject(e)),
        ),
      );
      const results = await Promise.all(attempts);
      expect(results.filter((r) => r === "ok")).toHaveLength(3);
      expect(results.filter((r) => r === "full")).toHaveLength(37);
      expect(await mk().get("system", "race")).toBe(0);
      const rows = await h.db.select().from(quotaDebits);
      expect(rows).toHaveLength(3);
    });

    it("N parallel debits against balance k succeed exactly k times and never go below zero", async () => {
      await h.db.insert(creditBalances).values({ ownerId: "k", balance: 7, lastTopupDay: "2026-12-06" });
      const ledgers = Array.from({ length: 8 }, () => mk());
      const results = await Promise.all(
        Array.from({ length: 60 }, (_, i) =>
          ledgers[i % ledgers.length]!.debit(id(), "system", "k").then(
            () => "ok" as const,
            (e: unknown) => (e instanceof InsufficientCreditsError ? ("full" as const) : Promise.reject(e)),
          ),
        ),
      );
      expect(results.filter((r) => r === "ok")).toHaveLength(7);
      const row = (await h.db.select().from(creditBalances)).find((r) => r.ownerId === "k");
      expect(row?.balance).toBe(0);
    });

    it("parallel debits and refunds keep the counter equal to the live debit rows", async () => {
      const l = mk();
      const jobs = Array.from({ length: 12 }, () => id());
      const settled = await Promise.all(
        jobs.map((j) =>
          l.debit(j, "system", "mix").then(
            () => j,
            () => null,
          ),
        ),
      );
      const admitted = settled.filter((j): j is string => j !== null);
      expect(admitted).toHaveLength(3);
      await Promise.all(admitted.slice(0, 2).map((j) => l.refund(j)));
      await Promise.all(jobs.slice(3).map((j) => l.debit(j, "system", "mix").catch(() => undefined)));
      const live = await h.db.select().from(quotaDebits);
      const rows = await h.db.select().from(creditBalances);
      expect(rows[0]?.balance).toBe(3 - live.length);
      expect(live.length).toBeLessThanOrEqual(3);
    });
  });
});
