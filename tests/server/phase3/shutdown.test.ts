import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createContainer } from "../../../src/server/container";
import { nullLogger } from "../../../src/server/adapters/log";
import { Hold, holdLlm, INPUT, makeRig, TEST_USER, until, type Rig } from "./support";

const ENV = { SPEND_CAP_USD_DAILY: "1", JOB_COST_RESERVE_USD: "0.05" };

let rig: Rig;
const holds: Hold[] = [];
beforeEach(async () => {
  rig = await makeRig();
});
afterEach(async () => {
  holds.splice(0).forEach((h) => h.open());
  await rig.cleanup();
});

describe("shutdown", () => {
  it("answers 503 QUEUE_CLOSED after orchestrator.close() and releases the spend reservation", async () => {
    const b = await rig.boot(ENV);
    b.c.orchestrator.close();
    const res = await b.post();
    expect(res.status).toBe(503);
    expect(res.json).toMatchObject({ error: { code: "QUEUE_CLOSED" } });
    expect(await rig.reservations()).toBe(0);
    expect((await b.c.spend.remaining()).usd).toBe(1);
    expect(b.c.repository.list()).toEqual([]);
    expect(await b.c.ledger.get()).toBe(1000);
  });

  it("returns drained false and aborts a job still running at the drain deadline", async () => {
    const hold = new Hold();
    holds.push(hold);
    const base = await rig.boot(ENV);
    const b = await rig.boot(ENV, { llmFactory: holdLlm(base.c, hold) });
    const id = (await b.post()).json.job!.id;
    await until(() => hold.waiting > 0, "the llm call");

    await expect(b.c.close({ drainTimeoutMs: 50 })).resolves.toEqual({ drained: false });

    expect(b.c.repository.get(id)).toMatchObject({ status: "failed", error: { code: "cancelled" } });
    expect((await b.c.jobStore.get(id))?.status).toBe("failed");
    expect(await rig.reservations()).toBe(0);
  });

  it("leaves a queued job queued in the database; a new container requeues it on recover()", async () => {
    const hold = new Hold();
    holds.push(hold);
    const base = await rig.boot(ENV);
    const b = await rig.boot(
      { ...ENV, RECOVERY_STALE_MS: "0", ADMIN_USER_IDS: TEST_USER },
      { llmFactory: holdLlm(base.c, hold), maxConcurrent: 1 },
    );
    const running = (await b.post()).json.job!.id;
    await until(() => hold.waiting > 0, "the llm call");
    const queued = (await b.post()).json.job!.id;
    expect((await b.c.jobStore.get(queued))?.status).toBe("queued");

    await expect(b.c.close({ drainTimeoutMs: 50 })).resolves.toEqual({ drained: false });

    expect((await b.c.jobStore.get(running))?.status).toBe("failed");
    expect((await b.c.jobStore.get(queued))?.status).toBe("queued");
    expect(b.c.repository.get(queued)?.status).toBe("queued");

    const next = await rig.boot({ ...ENV, RECOVERY_STALE_MS: "0" });
    const summary = await next.c.recover();
    expect(summary).toMatchObject({ requeued: 1, failedQueued: 0 });
    expect((await next.finish(queued)).status).toBe("ready");
    expect((await next.c.jobStore.get(queued))?.status).toBe("ready");
  });

  it("flushes the trailing job writes before it closes its own database", async () => {
    const hold = new Hold();
    holds.push(hold);
    const base = await rig.boot(ENV);
    const c = await createContainer(
      { FAKE_VENDORS: "1", PGLITE_MEMORY: "1", DATA_DIR: rig.sb.dir },
      {
        logger: nullLogger,
        outDir: rig.sb.outDir,
        voiceDir: rig.sb.voiceDir,
        fakeDelayScale: 0,
        llmFactory: holdLlm(base.c, hold),
      },
    );
    const id = c.orchestrator.submit(INPUT).id;
    await until(() => hold.waiting > 0, "the llm call");
    let statusAtDbClose: string | undefined = "not closed";
    const closeDb = c.db.close.bind(c.db);
    c.db.close = async () => {
      statusAtDbClose = (await c.jobStore.get(id))?.status;
      await closeDb();
    };

    await expect(c.close({ drainTimeoutMs: 50 })).resolves.toEqual({ drained: false });
    expect(statusAtDbClose).toBe("failed");
    expect(await c.dbHealthy()).toBe(false);
  });

  it("drains running jobs when there is no deadline", async () => {
    const b = await rig.boot(ENV);
    const id = (await b.post()).json.job!.id;
    await expect(b.c.close()).resolves.toEqual({ drained: true });
    expect(b.c.repository.get(id)?.status).toBe("ready");
    expect((await b.c.jobStore.get(id))?.status).toBe("ready");
  });

  it("is idempotent: later calls return the first outcome and do not throw", async () => {
    const b = await rig.boot(ENV);
    const first = b.c.close();
    const second = b.c.close({ drainTimeoutMs: 1 });
    expect(second).toBe(first);
    await expect(first).resolves.toEqual({ drained: true });
    await expect(b.c.close()).resolves.toEqual({ drained: true });
  });

  it("leaves a database passed in by the caller open and usable", async () => {
    const b = await rig.boot(ENV);
    await b.c.close();
    expect(await b.c.dbHealthy()).toBe(true);
    const other = await rig.boot(ENV);
    expect(await other.c.dbHealthy()).toBe(true);
  });

  it("closes a database it created itself", async () => {
    const c = await createContainer(
      { FAKE_VENDORS: "1", PGLITE_MEMORY: "1", DATA_DIR: rig.sb.dir },
      { logger: nullLogger, outDir: rig.sb.outDir, voiceDir: rig.sb.voiceDir, fakeDelayScale: 0 },
    );
    expect(await c.dbHealthy()).toBe(true);
    await c.close();
    expect(await c.dbHealthy()).toBe(false);
  });
});
