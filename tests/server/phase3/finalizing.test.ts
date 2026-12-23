import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SpendLedger } from "../../../src/core/ports";
import { systemClock } from "../../../src/server/adapters/clock";
import { PgSpendLedger } from "../../../src/server/db/adapters/spend-ledger";
import { Hold, makeRig, until, type Booted, type Rig, TEST_USER } from "./support";

const ENV = { QUOTA_DAILY: "1", SPEND_CAP_USD_DAILY: "1", JOB_COST_RESERVE_USD: "0.05" };

let rig: Rig;
const holds: Hold[] = [];
const hold = (): Hold => {
  const h = new Hold();
  holds.push(h);
  return h;
};
beforeEach(async () => {
  rig = await makeRig();
});
afterEach(async () => {
  holds.splice(0).forEach((h) => h.open());
  await rig.cleanup();
});

function gateReadyWrite(b: Booted, h: Hold): void {
  const store = b.c.jobStore;
  const original = store.update.bind(store);
  store.update = async (id, patch) => {
    if (patch.status === "ready") await h.wait();
    return original(id, patch);
  };
}

function gatedSpend(h: Hold): SpendLedger {
  const inner = new PgSpendLedger({ db: rig.db.db, capUsd: 1, clock: systemClock });
  return {
    reserve: (id, usd) => inner.reserve(id, usd),
    release: (id) => inner.release(id),
    remaining: () => inner.remaining(),
    async commit(id, actual) {
      await h.wait();
      return inner.commit(id, actual);
    },
  };
}

describe("cancel point of no return", () => {
  it("once the ready write has begun cancel() returns false and the API answers 409", async () => {
    const h = hold();
    const b = await rig.boot(ENV);
    gateReadyWrite(b, h);
    const id = (await b.post()).json.job!.id;
    await until(() => h.waiting > 0, "the ready write to park");

    expect(b.c.orchestrator.cancel(id)).toBe(false);
    const post = await b.req(`/api/jobs/${id}/cancel`, { method: "POST" });
    expect(post.status).toBe(409);
    const body = (await post.json()) as { error: { code: string; status?: string } };
    expect(body.error.code).toBe("NOT_CANCELLABLE");
    expect(body.error.status).toBe("verifying");
    expect((await b.req(`/api/jobs/${id}`, { method: "DELETE" })).status).toBe(409);

    h.open();
    const done = await b.finish(id);
    expect(done.status).toBe("ready");
    expect(done.error).toBeUndefined();
    await b.c.orchestrator.drain();
    const row = await b.c.jobStore.get(id);
    expect(row).toMatchObject({ status: "ready", artifactPrefix: `jobs/${id}` });
    expect(await b.c.ledger.get("system", TEST_USER)).toBe(0);
    expect(await rig.reservations()).toBe(0);
  });

  it("the failed attempts do not disturb a finalizing job", async () => {
    const h = hold();
    const b = await rig.boot(ENV);
    gateReadyWrite(b, h);
    const id = (await b.post()).json.job!.id;
    await until(() => h.waiting > 0, "the ready write to park");
    for (let i = 0; i < 3; i++) expect(b.c.orchestrator.cancel(id)).toBe(false);
    h.open();
    expect((await b.finish(id)).status).toBe("ready");
  });

  it("an abort just before the ready write ends the job cancelled", async () => {
    const h = hold();
    const b = await rig.boot(ENV, { spend: gatedSpend(h) });
    const id = (await b.post()).json.job!.id;
    await until(() => h.waiting > 0, "the spend commit to park");
    expect(rig.privateKeys(`jobs/${id}/`).length).toBeGreaterThan(0);

    expect(b.c.orchestrator.cancel(id)).toBe(true);
    h.open();
    const done = await b.finish(id);
    expect(done.status).toBe("failed");
    expect(done.error?.code).toBe("cancelled");
    await b.c.orchestrator.drain();

    const row = await b.c.jobStore.get(id);
    expect(row?.status).toBe("failed");
    expect(row?.error?.code).toBe("cancelled");
    expect(row?.artifactPrefix).toBeUndefined();
    expect(rig.publicKeys(`jobs/${id}/`)).toEqual([]);
    expect(await b.c.ledger.get("system", TEST_USER)).toBe(0);
    expect(await rig.reservations()).toBe(0);
  });

  it("a failure after the publish and before the ready write discards the published objects too", async () => {
    const b = await rig.boot(ENV);

    const inner = (b.c.orchestrator as unknown as { deps: { persistence?: { update(id: string, p: object): void } } })
      .deps.persistence;
    if (!inner) throw new Error("no persistence wired");
    const original = inner.update.bind(inner);
    inner.update = (id, patch) => {
      if ("cost" in patch) throw new Error("boom");
      original(id, patch);
    };
    const id = (await b.post()).json.job!.id;
    const done = await b.finish(id);
    expect(done.status).toBe("failed");
    expect(done.error?.code).toBe("internal_error");
    await b.c.orchestrator.drain();
    expect(rig.publicKeys(`jobs/${id}/`)).toEqual([]);
    expect((await b.c.jobStore.get(id))?.artifactPrefix).toBeUndefined();
  });

  it("the API accepts a cancel in that window with 202", async () => {
    const h = hold();
    const b = await rig.boot(ENV, { spend: gatedSpend(h) });
    const id = (await b.post()).json.job!.id;
    await until(() => h.waiting > 0, "the spend commit to park");
    expect((await b.req(`/api/jobs/${id}/cancel`, { method: "POST" })).status).toBe(202);
    h.open();
    expect((await b.finish(id)).error?.code).toBe("cancelled");
  });
});
