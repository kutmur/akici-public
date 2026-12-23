import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CapacityExhaustedError } from "../../../src/core/errors";
import { FakeClock } from "../../../src/server/adapters/clock";
import { FileSpendLedger } from "../../../src/server/adapters/fs/spend-ledger";

let dir: string;
let file: string;
const T0 = Date.parse("2026-12-06T10:00:00Z");
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "spend-"));
  file = join(dir, "spend.json");
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const mk = (clock = new FakeClock(T0), capCr?: number) => new FileSpendLedger({ file, capUsd: 10, capCr, clock });
const sys = (usd: number, cr = 0) => ({ provider: "gemini", usd, cr, countUsd: true });

describe("FileSpendLedger", () => {
  it("reserves, commits and releases", async () => {
    const l = mk();
    await l.reserve("a", 4);
    await l.reserve("b", 3);
    expect((await l.remaining()).usd).toBe(3);
    await l.commit("a", sys(1.5));
    await l.release("b");
    const r = await l.remaining();
    expect(r).toEqual({ usd: 8.5, cr: null, day: "2026-12-06" });
  });

  it("rejects when the cap would be exceeded", async () => {
    const l = mk();
    await l.reserve("a", 6);
    await expect(l.reserve("b", 4.01)).rejects.toBeInstanceOf(CapacityExhaustedError);
    await l.reserve("c", 4);
    expect((await l.remaining()).usd).toBe(0);
  });

  it("is idempotent for reserve and release", async () => {
    const l = mk();
    await l.reserve("a", 4);
    await l.reserve("a", 4);
    expect((await l.remaining()).usd).toBe(6);
    await l.release("a");
    await l.release("a");
    expect((await l.remaining()).usd).toBe(10);
  });

  it("rolls over at 21:00Z (Istanbul midnight)", async () => {
    const clock = new FakeClock(Date.parse("2026-12-06T20:59:00Z"));
    const l = mk(clock);
    await l.commit("a", sys(9));
    expect((await l.remaining()).usd).toBe(1);
    clock.advance(2 * 60_000);
    expect(await l.remaining()).toEqual({ usd: 10, cr: null, day: "2026-12-07" });
  });

  it("commits a stale reservation to the current day", async () => {
    const clock = new FakeClock(Date.parse("2026-12-06T20:59:00Z"));
    const l = mk(clock);
    await l.reserve("a", 5);
    clock.advance(2 * 60_000);
    await l.commit("a", sys(2));
    expect((await l.remaining()).usd).toBe(8);
  });

  it("a commit with countUsd false counts cr but not usd, without a reservation", async () => {
    const l = mk(undefined, 100);
    await l.commit("k", { provider: "gemini", usd: 5, cr: 30, countUsd: false });
    expect(await l.remaining()).toEqual({ usd: 10, cr: 70, day: "2026-12-06" });
  });

  it("persists across instances", async () => {
    const a = mk();
    await a.reserve("r", 2);
    await a.commit("c", sys(3));
    const b = mk();
    expect((await b.remaining()).usd).toBe(5);
    expect(JSON.parse(await readFile(file, "utf8")).days["2026-12-06"].reserved).toEqual({
      r: { usd: 2, at: expect.any(Number) },
    });
  });

  it("tolerates a corrupt or missing file", async () => {
    await writeFile(file, "{not json");
    const l = mk();
    expect((await l.remaining()).usd).toBe(10);
    await l.commit("c", sys(1));
    expect((await mk().remaining()).usd).toBe(9);
    await writeFile(file, JSON.stringify({ days: { "2026-12-06": { usd: "x", reserved: 5 } } }));
    expect((await mk().remaining()).usd).toBe(10);
  });

  it("serializes concurrent reservations", async () => {
    const l = mk();
    const results = await Promise.allSettled(Array.from({ length: 5 }, (_, i) => l.reserve(`j${i}`, 3)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3);
  });

  it("prunes days older than 7", async () => {
    const clock = new FakeClock(Date.parse("2026-12-01T10:00:00Z"));
    const l = mk(clock);
    for (let i = 0; i < 10; i++) {
      await l.commit(`j${i}`, sys(1));
      clock.advance(86_400_000);
    }
    expect(Object.keys(JSON.parse(await readFile(file, "utf8")).days)).toHaveLength(7);
  });
});

describe("FileSpendLedger reservation expiry", () => {
  const HOUR = 3_600_000;
  const read = async () => JSON.parse(await readFile(file, "utf8")).days as Record<string, { reserved: object }>;

  it("drops a reservation older than 6 hours on the next reserve and frees its capacity", async () => {
    const clock = new FakeClock(T0);
    const l = mk(clock);
    await l.reserve("old", 8);
    await expect(l.reserve("blocked", 5)).rejects.toBeInstanceOf(CapacityExhaustedError);
    clock.advance(6 * HOUR);
    expect((await l.remaining()).usd).toBe(2);
    clock.advance(1);
    await l.reserve("fresh", 5);
    expect(Object.keys((await read())["2026-12-06"]!.reserved)).toEqual(["fresh"]);
    expect((await l.remaining()).usd).toBe(5);
  });

  it("keeps a reservation younger than 6 hours", async () => {
    const clock = new FakeClock(T0);
    const l = mk(clock);
    await l.reserve("a", 8);
    clock.advance(5 * HOUR);
    await expect(l.reserve("b", 5)).rejects.toBeInstanceOf(CapacityExhaustedError);
    expect((await l.remaining()).usd).toBe(2);
  });

  it("drops reservations older than 6 hours when the file is loaded", async () => {
    const at = T0 - 7 * HOUR;
    await writeFile(
      file,
      JSON.stringify({
        days: { "2026-12-06": { usd: 1, cr: 0, reserved: { stale: { usd: 5, at }, live: { usd: 2, at: T0 - HOUR } } } },
      }),
    );
    const l = mk(new FakeClock(T0));
    expect(await l.remaining()).toEqual({ usd: 7, cr: null, day: "2026-12-06" });
  });

  it("stamps an old-format numeric reservation at load time and expires it 6 hours later", async () => {
    await writeFile(file, JSON.stringify({ days: { "2026-12-06": { usd: 0, cr: 0, reserved: { legacy: 6 } } } }));
    const clock = new FakeClock(T0);
    const l = mk(clock);
    expect((await l.remaining()).usd).toBe(4);
    await expect(l.reserve("big", 5)).rejects.toBeInstanceOf(CapacityExhaustedError);
    clock.advance(6 * HOUR);
    expect((await l.remaining()).usd).toBe(4);
    clock.advance(1);
    await l.reserve("big", 5);
    expect((await l.remaining()).usd).toBe(5);
    expect(Object.keys((await read())["2026-12-06"]!.reserved)).toEqual(["big"]);
  });

  it("persists the stamped time of a legacy reservation", async () => {
    await writeFile(file, JSON.stringify({ days: { "2026-12-06": { usd: 0, cr: 0, reserved: { legacy: 3 } } } }));
    const l = mk(new FakeClock(T0));
    await l.reserve("next", 1);
    const reserved = (await read())["2026-12-06"]!.reserved as Record<string, { usd: number; at: number }>;
    expect(reserved.legacy).toEqual({ usd: 3, at: T0 });
  });
});

describe("FileSpendLedger file path guard", () => {
  it.each([
    ["an empty", ""],
    ["a blank", "   "],
  ])("throws for %s file path", (_n, f) => {
    expect(() => new FileSpendLedger({ file: f, capUsd: 1, clock: new FakeClock(T0) })).toThrow(/non-empty/);
  });
});
