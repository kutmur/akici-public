import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CapacityExhaustedError } from "../../../src/core/errors";
import { FakeClock } from "../../../src/server/adapters/clock";
import { PgJobStore } from "../../../src/server/db/adapters/job-store";
import { PgSpendLedger } from "../../../src/server/db/adapters/spend-ledger";
import { spendReservations } from "../../../src/server/db/schema";
import { DB_DRIVERS, type TestDb } from "./pg-factory";

const pg = DB_DRIVERS.find((d) => d.name === "pg");
if (!pg) throw new Error("pg driver missing");

describe.skipIf(!pg.available)("real Postgres concurrency", () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await pg.create({ poolMax: 8 });
  });
  afterAll(() => t?.close());

  it("10 parallel reserve() calls against a cap that fits 3: exactly 3 succeed", async () => {
    const ledger = new PgSpendLedger({
      db: t.handle.db,
      capUsd: 10,
      clock: new FakeClock(Date.parse("2026-12-06T10:00:00Z")),
    });
    const results = await Promise.allSettled(Array.from({ length: 10 }, () => ledger.reserve(randomUUID(), 3)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3);
    for (const r of results) {
      if (r.status === "rejected") expect(r.reason).toBeInstanceOf(CapacityExhaustedError);
    }
    expect(await t.handle.db.select().from(spendReservations)).toHaveLength(3);
    expect((await ledger.remaining()).usd).toBe(1);
  });

  it("5 parallel claimInterrupted calls on one id: exactly one returns true", async () => {
    const store = new PgJobStore(t.handle.db);
    const at = Date.now() - 60_000;
    const id = randomUUID();
    await store.insert(
      { id, input: { prompt: "p", language: "auto" }, status: "queued", createdAt: at, updatedAt: at },
      { quotaKind: "system" },
    );
    await store.update(id, { status: "tts", updatedAt: at });
    const staleBefore = new Date(Date.now() - 30_000);
    const results = await Promise.all(Array.from({ length: 5 }, () => store.claimInterrupted(id, staleBefore)));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect((await store.get(id))?.error).toMatchObject({ stage: "tts", code: "INTERRUPTED" });
  });

  it("5 parallel claimQueued calls on one id: exactly one returns true", async () => {
    const store = new PgJobStore(t.handle.db);
    const at = Date.now() - 60_000;
    const id = randomUUID();
    await store.insert(
      { id, input: { prompt: "p", language: "auto" }, status: "queued", createdAt: at, updatedAt: at },
      { quotaKind: "system" },
    );
    const staleBefore = new Date(Date.now() - 30_000);
    const results = await Promise.all(Array.from({ length: 5 }, () => store.claimQueued(id, staleBefore)));
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it("a late ready write cannot undo a claimed failure under concurrency", async () => {
    const store = new PgJobStore(t.handle.db);
    const at = Date.now() - 60_000;
    const id = randomUUID();
    await store.insert(
      { id, input: { prompt: "p", language: "auto" }, status: "queued", createdAt: at, updatedAt: at },
      { quotaKind: "system" },
    );
    await store.update(id, { status: "verifying", updatedAt: at });
    await Promise.all([
      store.claimInterrupted(id, new Date(Date.now() - 30_000)),
      store.update(id, { status: "ready", title: "late" }),
    ]);

    const row = await store.get(id);
    expect(["ready", "failed"]).toContain(row?.status);
    await store.update(id, { status: row?.status === "ready" ? "failed" : "ready" });
    expect((await store.get(id))?.status).toBe(row?.status);
  });
});
