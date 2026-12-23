import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CapacityExhaustedError } from "../../../src/core/errors";
import type { SpendLedger } from "../../../src/core/ports";
import { FakeClock } from "../../../src/server/adapters/clock";
import { FileSpendLedger } from "../../../src/server/adapters/fs/spend-ledger";
import { PgSpendLedger } from "../../../src/server/db/adapters/spend-ledger";
import { spendDaily, spendReservations } from "../../../src/server/db/schema";
import { DB_DRIVERS, type TestDb } from "./pg-factory";

const T0 = Date.parse("2026-12-06T10:00:00Z");
const HOUR = 3_600_000;
const CAP = 10;

const ids = new Map<string, string>();
const uid = (name: string): string => {
  let v = ids.get(name);
  if (!v) {
    v = `00000000-0000-4000-8000-${String(ids.size + 1).padStart(12, "0")}`;
    ids.set(name, v);
  }
  return v;
};
const sys = (usd: number, cr = 0) => ({ provider: "gemini", usd, cr, countUsd: true });

type Make = (clock: FakeClock, capCr?: number) => Promise<SpendLedger>;
interface Factory {
  name: string;
  available: boolean;
  init(): Promise<void>;
  make: Make;
  cleanup(): Promise<void>;
  reset(): Promise<void>;
}

function fileFactory(): Factory {
  let dir = "";
  return {
    name: "FileSpendLedger",
    available: true,
    init: async () => {},
    reset: async () => {
      if (dir) await rm(dir, { recursive: true, force: true });
      dir = await mkdtemp(join(tmpdir(), "spend-contract-"));
    },
    make: async (clock, capCr) => new FileSpendLedger({ file: join(dir, "spend.json"), capUsd: CAP, capCr, clock }),
    cleanup: async () => {
      if (dir) await rm(dir, { recursive: true, force: true });
    },
  };
}

function pgFactory(driver: (typeof DB_DRIVERS)[number]): Factory {
  let t: TestDb | undefined;
  const handle = () => {
    if (!t) throw new Error("database not initialised");
    return t.handle;
  };
  return {
    name: `PgSpendLedger [${driver.name}]`,
    available: driver.available,
    init: async () => {
      t = await driver.create({ poolMax: 8 });
    },
    reset: async () => {
      await handle().db.delete(spendReservations);
      await handle().db.delete(spendDaily);
    },
    make: async (clock, capCr) => new PgSpendLedger({ db: handle().db, capUsd: CAP, capCr, clock }),
    cleanup: async () => {
      await t?.close();
    },
  };
}

const factories: Factory[] = [fileFactory(), ...DB_DRIVERS.map(pgFactory)];

for (const f of factories) {
  (f.available ? describe : describe.skip)(`SpendLedger contract: ${f.name}`, () => {
    beforeAll(() => f.init());
    afterAll(() => f.cleanup());
    beforeEach(() => f.reset());
    const mk = (clock = new FakeClock(T0), capCr?: number) => f.make(clock, capCr);

    it("reserves, commits and releases", async () => {
      const l = await mk();
      await l.reserve(uid("a"), 4);
      await l.reserve(uid("b"), 3);
      expect((await l.remaining()).usd).toBe(3);
      await l.commit(uid("a"), sys(1.5));
      await l.release(uid("b"));
      expect(await l.remaining()).toEqual({ usd: 8.5, cr: null, day: "2026-12-06" });
    });

    it("rejects when the cap would be exceeded", async () => {
      const l = await mk();
      await l.reserve(uid("a"), 6);
      await expect(l.reserve(uid("b"), 4.01)).rejects.toBeInstanceOf(CapacityExhaustedError);
      await l.reserve(uid("c"), 4);
      expect((await l.remaining()).usd).toBe(0);
    });

    it("is idempotent for reserve and release", async () => {
      const l = await mk();
      await l.reserve(uid("a"), 4);
      await l.reserve(uid("a"), 4);
      expect((await l.remaining()).usd).toBe(6);
      await l.release(uid("a"));
      await l.release(uid("a"));
      expect((await l.remaining()).usd).toBe(10);
    });

    it("rolls over at 21:00Z (Istanbul midnight)", async () => {
      const clock = new FakeClock(Date.parse("2026-12-06T20:59:00Z"));
      const l = await mk(clock);
      await l.commit(uid("a"), sys(9));
      expect((await l.remaining()).usd).toBe(1);
      clock.advance(2 * 60_000);
      expect(await l.remaining()).toEqual({ usd: 10, cr: null, day: "2026-12-07" });
    });

    it("commits a stale reservation to the current day", async () => {
      const clock = new FakeClock(Date.parse("2026-12-06T20:59:00Z"));
      const l = await mk(clock);
      await l.reserve(uid("a"), 5);
      clock.advance(2 * 60_000);
      await l.commit(uid("a"), sys(2));
      expect((await l.remaining()).usd).toBe(8);
    });

    it("a commit with countUsd false counts cr but not usd, without a reservation", async () => {
      const l = await mk(undefined, 100);
      await l.commit(uid("k"), { provider: "gemini", usd: 5, cr: 30, countUsd: false });
      expect(await l.remaining()).toEqual({ usd: 10, cr: 70, day: "2026-12-06" });
    });

    it("sums spend across providers", async () => {
      const l = await mk();
      await l.commit(uid("a"), { provider: "gemini", usd: 2, cr: 0, countUsd: true });
      await l.commit(uid("b"), { provider: "evren", usd: 3, cr: 0, countUsd: true });
      await l.commit(uid("c"), { provider: "gemini", usd: 1, cr: 0, countUsd: true });
      expect((await l.remaining()).usd).toBe(4);
    });

    it("serializes concurrent reservations: 10 parallel calls, cap fits 3", async () => {
      const l = await mk();
      const results = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => l.reserve(uid(`j${i}`), 3)));
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3);
      for (const r of results) {
        if (r.status === "rejected") expect(r.reason).toBeInstanceOf(CapacityExhaustedError);
      }
    });

    it("drops a reservation older than 6 hours on the next reserve and frees its capacity", async () => {
      const clock = new FakeClock(T0);
      const l = await mk(clock);
      await l.reserve(uid("old"), 8);
      await expect(l.reserve(uid("blocked"), 5)).rejects.toBeInstanceOf(CapacityExhaustedError);
      clock.advance(6 * HOUR);
      expect((await l.remaining()).usd).toBe(2);
      clock.advance(1);
      await l.reserve(uid("fresh"), 5);
      expect((await l.remaining()).usd).toBe(5);
    });

    it("keeps a reservation younger than 6 hours", async () => {
      const clock = new FakeClock(T0);
      const l = await mk(clock);
      await l.reserve(uid("a"), 8);
      clock.advance(5 * HOUR);
      await expect(l.reserve(uid("b"), 5)).rejects.toBeInstanceOf(CapacityExhaustedError);
      expect((await l.remaining()).usd).toBe(2);
    });
  });
}
