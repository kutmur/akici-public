import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { users } from "../../../src/server/db/schema";
import { INPUT, makeRig, newJobId, type Rig } from "../phase3/support";

const ENV = { QUOTA_DAILY: "1000", RECOVERY_STALE_MS: "0" };

let rig: Rig;
beforeEach(async () => {
  rig = await makeRig();
  await rig.db.db.insert(users).values({ id: "owner-1" });
});
afterEach(() => rig.cleanup());

describe("owner and moderation passthrough", () => {
  it("stores owner_id and moderation_status on a submitted job", async () => {
    const b = await rig.boot(ENV);
    const job = b.c.orchestrator.submit(INPUT, {
      quotaKind: "system",
      ownerId: "owner-1",
      moderationStatus: "passed",
    });
    await b.finish(job.id);
    await b.c.orchestrator.drain();
    const row = await b.c.jobStore.get(job.id);
    expect(row?.ownerId).toBe("owner-1");
    const raw = await rig.db.db.query.jobs.findFirst({ where: (j, { eq }) => eq(j.id, job.id) });
    expect(raw?.moderationStatus).toBe("passed");
  });

  it("defaults to no owner and is settled by output moderation", async () => {
    const b = await rig.boot(ENV);
    const job = b.c.orchestrator.submit(INPUT, { quotaKind: "system" });
    await b.finish(job.id);
    await b.c.orchestrator.drain();
    const raw = await rig.db.db.query.jobs.findFirst({ where: (j, { eq }) => eq(j.id, job.id) });
    expect(raw).toMatchObject({ ownerId: null, moderationStatus: "passed" });
  });

  it("recovery requeues a queued job under its stored owner", async () => {
    const before = await rig.boot(ENV);
    const id = newJobId();
    const now = Date.now();
    await before.c.jobStore.insert(
      { id, input: INPUT, status: "queued", createdAt: now, updatedAt: now },
      { quotaKind: "system", ownerId: "owner-1" },
    );
    await before.c.spend.reserve(id, 0.05);

    const after = await rig.boot(ENV);
    const spy = vi.spyOn(after.c.orchestrator, "submit");
    expect((await after.c.recover()).requeued).toBe(1);
    expect(spy.mock.calls[0]?.[1]).toMatchObject({ quotaKind: "system", ownerId: "owner-1" });
    await after.finish(id);
    await after.c.orchestrator.drain();
    expect((await after.c.jobStore.get(id))?.ownerId).toBe("owner-1");
  });
});
