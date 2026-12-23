import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tempDir } from "../../support/tmp";
import { nullLogger } from "../../../src/server/adapters/log";
import { FileCreditLedger } from "../../../src/server/adapters/fs/credit-ledger";
import { createTestDb } from "../../../src/server/db/testing";
import { closingWith } from "../pipeline/helpers";
import { createContainer, type Container } from "../../../src/server/container";

let tmp: ReturnType<typeof tempDir>;
const made: Array<Pick<Container, "close">> = [];
beforeEach(() => {
  tmp = tempDir("refund-wrapper");
});
afterEach(async () => {
  await Promise.all(made.splice(0).map((c) => c.close()));
  tmp.cleanup();
});

async function build(env: Record<string, string>, start: number): Promise<Container> {
  const db = await createTestDb();
  const c = await createContainer(
    { FAKE_VENDORS: "1", PGLITE_MEMORY: "1", DATA_DIR: tmp.dir, ...env },
    {
      outDir: tmp.dir,
      voiceDir: tmp.dir,
      fakeDelayScale: 0,
      logger: nullLogger,
      ledger: new FileCreditLedger(join(tmp.dir, "credits.json"), start),
      db,
    },
  );
  made.push(closingWith(c, db));
  return c;
}

const make = (start = 5): Promise<Container> => build({}, start);

const input = { prompt: "Photosynthesis", language: "en" } as const;

describe("container repository refund wrapper", () => {
  it("restores the balance exactly once when a job is marked failed twice", async () => {
    const c = await make();
    const start = await c.ledger.get();
    const job = c.repository.create(input);
    expect(await c.ledger.debit(job.id)).toBe(start - 1);

    c.repository.update(job.id, { status: "failed" });
    c.repository.update(job.id, { status: "failed" });

    expect(await c.ledger.get()).toBe(start);
  });

  it("does not refund a job that has not failed", async () => {
    const c = await make();
    const start = await c.ledger.get();
    const job = c.repository.create(input);
    await c.ledger.debit(job.id);
    c.repository.update(job.id, { status: "llm" });
    expect(await c.ledger.get()).toBe(start - 1);
  });

  it("refunds a job driven to failed by an injected stage failure, once", async () => {
    const c = await build({ FAKE_FAIL_STAGE: "tts" }, 5);
    const start = await c.ledger.get();
    const job = c.orchestrator.submit(input);
    await c.ledger.debit(job.id);
    for (let i = 0; i < 400 && c.repository.get(job.id)?.status !== "failed"; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(c.repository.get(job.id)?.status).toBe("failed");
    c.repository.update(job.id, { status: "failed" });
    expect(await c.ledger.get()).toBe(start);
  });

  it("keeps the credit when the refund lands before the debit (no credit lost)", async () => {
    const c = await make();
    const start = await c.ledger.get();
    const job = c.repository.create(input);
    c.repository.update(job.id, { status: "failed" });
    await c.ledger.debit(job.id);
    expect(await c.ledger.get()).toBe(start);
  });
});
