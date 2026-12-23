import { count } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CreditLedger } from "../../../src/core/ports/credit-ledger";
import { createDisabledModerator } from "../../../src/server/abuse/moderation";
import { jobs } from "../../../src/server/db/schema";
import { makeRig, TEST_USER, type Rig } from "../phase3/support";

let rig: Rig;
beforeEach(async () => {
  rig = await makeRig();
});
afterEach(() => rig.cleanup());

const jobRows = async (): Promise<number> => (await rig.db.db.select({ n: count() }).from(jobs))[0]?.n ?? 0;

describe("POST /api/jobs moderation in production", () => {
  it("refuses with 503 MODERATION_UNAVAILABLE and debits nothing when the moderator is disabled and fail-closed is the default", async () => {
    const env = { NODE_ENV: "production", ALLOW_FAKE_AUTH: "1" };
    const base = await rig.boot(env);
    const debit = vi.fn<CreditLedger["debit"]>((j, k, o) => base.c.ledger.debit(j, k, o));
    const ledger: CreditLedger = {
      get: (k, o) => base.c.ledger.get(k, o),
      debit,
      refund: (j, k, o) => base.c.ledger.refund(j, k, o),
    };
    const moderator = createDisabledModerator({ production: true });
    const b = await rig.boot(env, { moderator, ledger });
    expect(b.c.moderationFailClosed).toBe(true);
    expect(b.logs.some((l) => l.includes("moderation.mode") && l.includes("fail-closed"))).toBe(true);
    const before = await b.c.ledger.get("system", TEST_USER);

    const r = await b.post();
    expect(r.status).toBe(503);
    expect((r.json.error as { code?: string } | undefined)?.code).toBe("MODERATION_UNAVAILABLE");
    expect(debit).not.toHaveBeenCalled();
    expect(await b.c.ledger.get("system", TEST_USER)).toBe(before);
    expect(await jobRows()).toBe(0);
    expect(await rig.reservations()).toBe(0);
  });
});
