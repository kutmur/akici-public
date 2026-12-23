import { readFileSync, writeFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { join } from "node:path";
import { tempDir } from "../../support/tmp";
import { InsufficientCreditsError } from "../../../src/core/ports/credit-ledger";
import { FileCreditLedger } from "../../../src/server/adapters/fs/credit-ledger";

const dirs: ReturnType<typeof tempDir>[] = [];
const mk = () => {
  const t = tempDir("ledger");
  dirs.push(t);
  return t.dir;
};
afterEach(() => {
  for (const t of dirs.splice(0)) t.cleanup();
});
function make(start = 3, dir = mk()) {
  return new FileCreditLedger(join(dir, "credits.json"), start);
}

describe("FileCreditLedger", () => {
  it("starts at the configured quota", async () => {
    expect(await make(4).get()).toBe(4);
    expect(await new FileCreditLedger(join(mk(), "c.json")).get()).toBe(10);
  });

  it("debits once per job", async () => {
    const l = make();
    expect(await l.debit("a")).toBe(2);
    expect(await l.debit("a")).toBe(2);
    expect(await l.debit("b")).toBe(1);
  });

  it("throws InsufficientCreditsError at zero", async () => {
    const l = make(1);
    await l.debit("a");
    await expect(l.debit("b")).rejects.toBeInstanceOf(InsufficientCreditsError);
    expect(await l.get()).toBe(0);
    expect(await l.debit("a")).toBe(0);
  });

  it("refunds once per job", async () => {
    const l = make();
    await l.debit("a");
    expect(await l.refund("a")).toBe(3);
    expect(await l.refund("a")).toBe(3);
  });

  it("ignores refunds for jobs that were never debited", async () => {
    const l = make();
    expect(await l.refund("never")).toBe(3);
  });

  it("does not re-debit a refunded job", async () => {
    const l = make();
    await l.debit("a");
    await l.refund("a");
    expect(await l.debit("a")).toBe(3);
  });

  it("persists debits and refunds across instances", async () => {
    const dir = mk();
    const a = make(3, dir);
    await a.debit("j");
    await a.debit("k");
    const b = make(99, dir);
    expect(await b.get()).toBe(1);
    expect(await b.debit("j")).toBe(1);
    expect(await b.refund("j")).toBe(2);
    const c = make(99, dir);
    expect(await c.get()).toBe(2);
    expect(await c.refund("j")).toBe(2);
  });

  it("writes only balance, debitedJobs and refundedJobs", async () => {
    const dir = mk();
    await make(3, dir).debit("j");
    const saved = JSON.parse(readFileSync(join(dir, "credits.json"), "utf8")) as Record<string, unknown>;
    expect(Object.keys(saved).sort()).toEqual(["balance", "debitedJobs", "refundedJobs"]);
  });

  it("loads an old-format file with history and seenTx and keeps the balance", async () => {
    const dir = mk();
    writeFileSync(
      join(dir, "credits.json"),
      JSON.stringify({
        balance: 7,
        debitedJobs: ["old"],
        refundedJobs: [],
        history: [{ method: "card-test", pack: "starter" }],
        seenTx: ["sig1"],
      }),
    );
    const l = make(99, dir);
    expect(await l.get()).toBe(7);
    expect(await l.debit("old")).toBe(7);
    expect(await l.debit("new")).toBe(6);
    expect(await l.refund("old")).toBe(7);
    const saved = JSON.parse(readFileSync(join(dir, "credits.json"), "utf8")) as Record<string, unknown>;
    expect(saved).not.toHaveProperty("history");
    expect(saved).not.toHaveProperty("seenTx");
  });

  it("falls back to the start quota on a corrupt file", async () => {
    const dir = mk();
    writeFileSync(join(dir, "credits.json"), "{not json");
    expect(await make(5, dir).get()).toBe(5);
  });

  it("serializes parallel debits", async () => {
    const l = make(10);
    await Promise.all(Array.from({ length: 10 }, (_, i) => l.debit(`j${i}`)));
    expect(await l.get()).toBe(0);
  });
});
