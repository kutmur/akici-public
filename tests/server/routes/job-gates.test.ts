import { count, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Moderator, TurnstileOutcome } from "../../../src/core/ports/abuse";
import type { CreditLedger } from "../../../src/core/ports/credit-ledger";
import type { ConfiguredTurnstileVerifier } from "../../../src/server/abuse/turnstile";
import { jobs } from "../../../src/server/db/schema";
import { FakeModerator } from "../../../src/server/fakes/fake-moderation";
import { FakeTurnstileVerifier } from "../../../src/server/fakes/fake-turnstile";
import { Hold, holdLlm, makeRig, until, PROMPT, TEST_USER, type Booted, type Rig } from "../phase3/support";

let rig: Rig;
beforeEach(async () => {
  rig = await makeRig();
});
afterEach(() => rig.cleanup());

const ANON = { authorization: "" };

interface Spies {
  turnstile: ConfiguredTurnstileVerifier & { verify: ReturnType<typeof vi.fn> };
  moderator: Moderator & { check: ReturnType<typeof vi.fn> };
  ledger: CreditLedger & { get: ReturnType<typeof vi.fn>; debit: ReturnType<typeof vi.fn> };
}

async function boot(env: Record<string, string> = {}, failOpen = true): Promise<{ b: Booted; spies: Spies }> {
  const base = await rig.boot(env);
  const fakeTs = new FakeTurnstileVerifier();
  const fakeMod = new FakeModerator();
  const spies: Spies = {
    turnstile: { failOpen, verify: vi.fn((t: string | undefined) => fakeTs.verify(t)) },
    moderator: { check: vi.fn((t: string) => fakeMod.check(t)) },
    ledger: {
      get: vi.fn((k, o) => base.c.ledger.get(k, o)),
      debit: vi.fn((j, k, o) => base.c.ledger.debit(j, k, o)),
      refund: (j, k, o) => base.c.ledger.refund(j, k, o),
    },
  };
  const b = await rig.boot(env, { turnstile: spies.turnstile, moderator: spies.moderator, ledger: spies.ledger });
  return { b, spies };
}

async function signUp(b: Booted, id: string, opts: { terms?: boolean } = {}): Promise<Record<string, string>> {
  await b.c.users.upsertFromAuth({ id, email: `${id}@fake.local` });
  if (opts.terms !== false) await b.c.users.acceptTerms(id, b.c.auth.termsVersion);
  return { authorization: `Bearer fake:${id}` };
}

const jobCount = async (): Promise<number> => (await rig.db.db.select({ n: count() }).from(jobs))[0]?.n ?? 0;
const expectNoDownstream = (s: Spies): void => {
  expect(s.turnstile.verify).not.toHaveBeenCalled();
  expect(s.moderator.check).not.toHaveBeenCalled();
  expect(s.ledger.get).not.toHaveBeenCalled();
};
const codeOf = async (res: { json: Record<string, unknown> }): Promise<unknown> =>
  (res.json.error as { code?: string } | undefined)?.code;

describe("POST /api/jobs gate order", () => {
  it("1: an anonymous request is a 401 before Turnstile, moderation and quota", async () => {
    const { b, spies } = await boot();
    const r = await b.post(PROMPT, ANON);
    expect(r.status).toBe(401);
    expect(await codeOf(r)).toBe("UNAUTHENTICATED");
    expectNoDownstream(spies);
    expect(await jobCount()).toBe(0);
  });

  it("2: a banned user is a 403 BANNED before Turnstile", async () => {
    const { b, spies } = await boot();
    const h = await signUp(b, "banned1");
    await b.c.users.setBanned("banned1", true);
    const r = await b.post(PROMPT, h);
    expect(r.status).toBe(403);
    expect(await codeOf(r)).toBe("BANNED");
    expectNoDownstream(spies);
  });

  it("3: a fresh signed-in user who accepted the terms generates right away, and the 4th job that day is refused", async () => {
    const { b, spies } = await boot({ BETA_INVITE_ONLY: "1", QUOTA_DAILY: "3" });
    const fresh = await signUp(b, "fresh1");
    for (let i = 0; i < 3; i++) {
      const ok = await b.post({ ...PROMPT, prompt: `${PROMPT.prompt} ${i}` }, fresh);
      expect(ok.status).toBe(202);
      await b.finish(ok.json.job!.id);
    }
    expect(spies.ledger.debit).toHaveBeenCalledTimes(3);
    const before = await jobCount();
    const fourth = await b.post({ ...PROMPT, prompt: `${PROMPT.prompt} 3` }, fresh);
    expect(fourth.status).toBe(403);
    expect(await codeOf(fourth)).toBe("INSUFFICIENT_CREDITS");
    expect((fourth.json.error as { message?: string }).message).toBe("Daily limit reached. Try again tomorrow.");
    expect(spies.ledger.debit).toHaveBeenCalledTimes(3);
    expect(await jobCount()).toBe(before);
  });

  it("4: terms must be accepted, before the rate limit and Turnstile", async () => {
    const { b, spies } = await boot();
    const h = await signUp(b, "noterms", { terms: false });
    const r = await b.post(PROMPT, h);
    expect(r.status).toBe(403);
    expect(await codeOf(r)).toBe("TERMS_REQUIRED");
    expectNoDownstream(spies);
  });

  it("4b: an admin who has not accepted the terms is still blocked", async () => {
    const { b, spies } = await boot({ ADMIN_USER_IDS: "boss" });
    const boss = await signUp(b, "boss", { terms: false });
    const r = await b.post(PROMPT, boss);
    expect(r.status).toBe(403);
    expect(await codeOf(r)).toBe("TERMS_REQUIRED");
    expectNoDownstream(spies);
  });

  it("5: the per-IP limit answers 429 with Retry-After before Turnstile is asked again", async () => {
    const { b, spies } = await boot({ RATE_LIMIT_PER_IP_PER_MIN: "1" });
    const first = await b.post(PROMPT);
    expect(first.status).toBe(202);
    expect(spies.turnstile.verify).toHaveBeenCalledTimes(1);
    expect(spies.turnstile.verify.mock.calls[0]?.[2]).toBe("generate");
    const res = await b.req("/api/jobs", { method: "POST", body: JSON.stringify(PROMPT) });
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("RATE_LIMITED");
    expect(spies.turnstile.verify).toHaveBeenCalledTimes(1);
    await b.finish(first.json.job!.id);
  });

  it("5b: the hourly limit applies too", async () => {
    const { b, spies } = await boot({ RATE_LIMIT_JOBS_PER_IP_PER_HOUR: "1" });
    const first = await b.post(PROMPT);
    expect(first.status).toBe(202);
    const second = await b.post(PROMPT);
    expect(second.status).toBe(429);
    expect(spies.turnstile.verify).toHaveBeenCalledTimes(1);
    await b.finish(first.json.job!.id);
  });

  it("5c: the per-user hourly limit applies per account, not per IP", async () => {
    const { b, spies } = await boot({ RATE_LIMIT_JOBS_PER_USER_PER_HOUR: "1" });
    const alice = await signUp(b, "alice5c");
    const bob = await signUp(b, "bob5c");
    const first = await b.post(PROMPT, alice);
    expect(first.status).toBe(202);
    const second = await b.post(PROMPT, alice);
    expect(second.status).toBe(429);
    expect(await codeOf(second)).toBe("RATE_LIMITED");
    expect(spies.turnstile.verify).toHaveBeenCalledTimes(2);
    const other = await b.post(PROMPT, bob);
    expect(other.status).toBe(202);
    await b.finish(first.json.job!.id);
    await b.finish(other.json.job!.id);
  });

  it("5d: a failed Turnstile does not consume the per-user hourly limit", async () => {
    const { b } = await boot({ RATE_LIMIT_JOBS_PER_USER_PER_HOUR: "1" });
    const alice = await signUp(b, "alice5d");
    for (let i = 0; i < 3; i++) {
      const bad = await b.post(PROMPT, { ...alice, "x-turnstile-token": "fake-invalid" });
      expect(bad.status).toBe(403);
    }
    const ok = await b.post(PROMPT, alice);
    expect(ok.status).toBe(202);
    const again = await b.post(PROMPT, alice);
    expect(again.status).toBe(429);
    await b.finish(ok.json.job!.id);
  });

  it("6: a failed Turnstile is a 403 and moderation and quota are never reached", async () => {
    const { b, spies } = await boot();
    const r = await b.post(PROMPT, { "x-turnstile-token": "fake-invalid" });
    expect(r.status).toBe(403);
    expect(await codeOf(r)).toBe("TURNSTILE_FAILED");
    expect(spies.turnstile.verify).toHaveBeenCalledTimes(1);
    expect(spies.moderator.check).not.toHaveBeenCalled();
    expect(spies.ledger.get).not.toHaveBeenCalled();

    const none = await b.post(PROMPT, { "x-turnstile-token": "" });
    expect(none.status).toBe(403);
    expect(await jobCount()).toBe(0);
  });

  it("6b: an unavailable Turnstile lets the request through when it fails open (and logs it)", async () => {
    const { b, spies } = await boot({}, true);
    const r = await b.post(PROMPT, { "x-turnstile-token": "fake-unavailable" });
    expect(r.status).toBe(202);
    expect(spies.moderator.check).toHaveBeenCalledTimes(1);
    expect(b.logs.some((l) => l.includes("turnstile.fail_open"))).toBe(true);
    await b.finish(r.json.job!.id);
  });

  it("6c: an unavailable Turnstile is a 503 when it fails closed", async () => {
    const { b, spies } = await boot({}, false);
    const r = await b.post(PROMPT, { "x-turnstile-token": "fake-unavailable" });
    expect(r.status).toBe(503);
    expect(await codeOf(r)).toBe("TURNSTILE_UNAVAILABLE");
    expect(spies.moderator.check).not.toHaveBeenCalled();
    expect(spies.ledger.get).not.toHaveBeenCalled();
  });

  it("7: a cache hit is served after the quota pre-check and moderation, which run before the intent decision", async () => {
    const { b, spies } = await boot({ AKICI_PROMPT_CACHE: "1", AKICI_CACHE_CHARGE: "0" });
    const first = await b.post(PROMPT);
    expect(first.status).toBe(202);
    await b.finish(first.json.job!.id);
    await b.c.orchestrator.drain();
    spies.moderator.check.mockClear();
    spies.ledger.get.mockClear();
    const hit = await b.post(PROMPT);
    expect(hit.status).toBe(202);
    expect(hit.json.cached).toBe(true);
    expect(spies.moderator.check).toHaveBeenCalledTimes(1);

    expect(spies.ledger.debit).toHaveBeenCalledTimes(1);
  });

  it("7c: a cache hit still works for a user whose quota is used up (hits are free)", async () => {
    const { b, spies } = await boot({ AKICI_PROMPT_CACHE: "1", AKICI_CACHE_CHARGE: "0", QUOTA_DAILY: "1" });
    const first = await b.post(PROMPT);
    await b.finish(first.json.job!.id);
    await b.c.orchestrator.drain();
    spies.moderator.check.mockClear();
    const again = await b.post(PROMPT);
    expect(again.status).toBe(202);
    expect(again.json.cached).toBe(true);
    const fresh = await b.post({ ...PROMPT, prompt: "A different prompt entirely" });
    expect(fresh.status).toBe(403);
    expect(spies.moderator.check).toHaveBeenCalledTimes(2);
  });

  it("8: an over-quota user is a 403 before moderation costs a call", async () => {
    const { b, spies } = await boot({ QUOTA_DAILY: "0" });
    const r = await b.post(PROMPT);
    expect(r.status).toBe(403);
    expect(await codeOf(r)).toBe("INSUFFICIENT_CREDITS");
    expect(spies.ledger.get).toHaveBeenCalledWith("system", "tester");
    expect(spies.moderator.check).not.toHaveBeenCalled();
    expect(await jobCount()).toBe(0);
  });

  it("9: a flagged prompt is a 400 PROMPT_REJECTED after the quota pre-check, with no debit and no job", async () => {
    const { b, spies } = await boot();
    const r = await b.post({ ...PROMPT, prompt: "bad [[flag]] prompt" });
    expect(r.status).toBe(400);
    expect(await codeOf(r)).toBe("PROMPT_REJECTED");
    expect(spies.ledger.get).toHaveBeenCalledTimes(1);
    expect(spies.moderator.check).toHaveBeenCalledTimes(1);
    expect(spies.ledger.debit).not.toHaveBeenCalled();
    expect(await jobCount()).toBe(0);
    expect(await rig.reservations()).toBe(0);
  });

  it("9b: MODERATION_FAIL_CLOSED turns an unavailable check into a 503 MODERATION_UNAVAILABLE with nothing debited or reserved", async () => {
    const { b, spies } = await boot({ MODERATION_FAIL_CLOSED: "1" });
    const down = await b.post({ ...PROMPT, prompt: "outage [[modfail]] prompt" });
    expect(down.status).toBe(503);
    expect(await codeOf(down)).toBe("MODERATION_UNAVAILABLE");
    expect(spies.ledger.debit).not.toHaveBeenCalled();
    expect(await jobCount()).toBe(0);
    expect(await rig.reservations()).toBe(0);
    const ok = await b.post(PROMPT);
    expect(ok.status).toBe(202);
    await b.finish(ok.json.job!.id);
  });

  it("9d: a busy moderation permit wait under MODERATION_FAIL_CLOSED answers 503 SERVICE_BUSY with no debit", async () => {
    const { b, spies } = await boot({ MODERATION_FAIL_CLOSED: "1" });
    spies.moderator.check.mockResolvedValueOnce({ status: "unavailable", reason: "busy" });
    const busy = await b.post(PROMPT);
    expect(busy.status).toBe(503);
    expect(await codeOf(busy)).toBe("SERVICE_BUSY");
    expect(spies.ledger.debit).not.toHaveBeenCalled();
    expect(await jobCount()).toBe(0);
    expect(await rig.reservations()).toBe(0);
  });

  it("9e: a busy moderation permit wait is allowed when moderation fails open", async () => {
    const { b, spies } = await boot();
    spies.moderator.check.mockResolvedValueOnce({ status: "unavailable", reason: "busy" });
    const res = await b.post(PROMPT);
    expect(res.status).toBe(202);
    await b.finish(res.json.job!.id);
  });

  it("9c: the startup log says which moderation mode runs", async () => {
    const open = await boot();
    expect(open.b.logs.some((l) => l.includes("moderation.mode") && l.includes("fail-open"))).toBe(true);
    const closed = await boot({ MODERATION_FAIL_CLOSED: "1" });
    expect(closed.b.logs.some((l) => l.includes("moderation.mode") && l.includes("fail-closed"))).toBe(true);
  });

  it("7b: a prompt moderation outage allows the job and output moderation then decides its status", async () => {
    const { b } = await boot();
    const down = await b.post({ ...PROMPT, prompt: "outage [[modfail]] prompt" });
    expect(down.status).toBe(202);
    await b.finish(down.json.job!.id);
    await b.c.orchestrator.drain();
    const ok = await b.post(PROMPT);
    expect(ok.status).toBe(202);
    await b.finish(ok.json.job!.id);
    await b.c.orchestrator.drain();
    const status = async (id: string): Promise<string | undefined> =>
      (await rig.db.db.select({ s: jobs.moderationStatus }).from(jobs).where(eq(jobs.id, id)))[0]?.s;
    expect(await status(down.json.job!.id)).toBe("passed");
    expect(await status(ok.json.job!.id)).toBe("passed");
  });

  it("7c: a Controversial pass runs the job but keeps it 'pending' (never public or cached)", async () => {
    const { b, spies } = await boot();
    spies.moderator.check.mockResolvedValue({ status: "passed", controversial: true });
    const r = await b.post(PROMPT);
    expect(r.status).toBe(202);
    await b.finish(r.json.job!.id);
    await b.c.orchestrator.drain();
    const row = (await rig.db.db.select({ s: jobs.moderationStatus }).from(jobs).where(eq(jobs.id, r.json.job!.id)))[0];
    expect(row?.s).toBe("pending");
  });

  it("10: quota still refuses first, and the spend cap never refuses a job", async () => {
    const { b, spies } = await boot({ QUOTA_DAILY: "0", SPEND_CAP_USD_DAILY: "0.01", JOB_COST_RESERVE_USD: "0.05" });
    const quota = await b.post(PROMPT);
    expect(quota.status).toBe(403);
    expect(spies.ledger.get).toHaveBeenCalled();
    const capped = await boot({ SPEND_CAP_USD_DAILY: "0.01", JOB_COST_RESERVE_USD: "0.05" });
    const cap = await capped.b.post(PROMPT);
    expect(cap.status).toBe(202);
    expect(capped.spies.ledger.get).toHaveBeenCalledWith("system", "tester");
  });

  it("serializes a user's parallel POSTs: 5 at once with a limit of 1 start exactly one job and leak no reservation", async () => {
    const { b, spies } = await boot({
      QUOTA_DAILY: "1",
      SPEND_CAP_USD_DAILY: "5",
      JOB_COST_RESERVE_USD: "0.5",
      ADMIN_USER_IDS: TEST_USER,
    });
    const decide = vi.spyOn(b.c.intent, "decide");
    const results = await Promise.all(Array.from({ length: 5 }, () => b.post(PROMPT)));
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([202, 403, 403, 403, 403]);
    expect(await jobCount()).toBe(1);
    expect(spies.moderator.check).toHaveBeenCalledTimes(1);
    expect(decide).toHaveBeenCalledTimes(1);

    expect((await b.c.spend.remaining()).usd).toBeCloseTo(5 - 0.5, 6);
    expect(await rig.reservations()).toBe(1);
    await b.finish(results.find((r) => r.status === 202)!.json.job!.id);
    await b.c.orchestrator.drain();
    expect(await rig.reservations()).toBe(0);
  });

  it("7: a cache hit runs after Turnstile, the quota pre-check and moderation, and creates no row", async () => {
    const { b, spies } = await boot({ AKICI_PROMPT_CACHE: "1" });
    const first = await b.post({ ...PROMPT, forceNew: true });
    await b.finish(first.json.job!.id);
    await b.c.orchestrator.drain();
    spies.turnstile.verify.mockClear();
    spies.moderator.check.mockClear();
    spies.ledger.get.mockClear();
    const rows = await jobCount();
    const hit = await b.post(PROMPT);
    expect(hit.status).toBe(202);
    expect(hit.json.cacheMode).toBe("hit");
    expect(spies.turnstile.verify).toHaveBeenCalledTimes(1);
    expect(spies.moderator.check).toHaveBeenCalledTimes(1);
    expect(spies.ledger.get).toHaveBeenCalledTimes(1);
    expect(await jobCount()).toBe(rows);
  });

  it("the job runs with the owner and moderation status, and the debit is owner-scoped", async () => {
    const { b, spies } = await boot();
    const r = await b.post(PROMPT);
    expect(r.status).toBe(202);
    expect(spies.ledger.debit).toHaveBeenCalledWith(r.json.job!.id, "system", "tester");
    await b.finish(r.json.job!.id);
    await b.c.orchestrator.drain();
    expect((await b.c.jobStore.get(r.json.job!.id))?.ownerId).toBe("tester");
  });

  it("a Turnstile token outcome type is respected for each fake token", async () => {
    const fake = new FakeTurnstileVerifier();
    const outcomes: TurnstileOutcome[] = await Promise.all(
      ["fake-ok", "fake-invalid", "fake-unavailable", undefined].map((t) => fake.verify(t)),
    );
    expect(outcomes).toEqual(["ok", "invalid", "unavailable", "invalid"]);
  });
});

describe("POST /api/jobs one active job per user", () => {
  async function held(env: Record<string, string> = {}): Promise<{ b: Booted; spies: Spies; hold: Hold }> {
    const base = await rig.boot(env);
    const hold = new Hold();
    const fakeMod = new FakeModerator();
    const fakeTs = new FakeTurnstileVerifier();
    const spies: Spies = {
      turnstile: { failOpen: true, verify: vi.fn((t: string | undefined) => fakeTs.verify(t)) },
      moderator: { check: vi.fn((t: string) => fakeMod.check(t)) },
      ledger: {
        get: vi.fn((k, o) => base.c.ledger.get(k, o)),
        debit: vi.fn((j, k, o) => base.c.ledger.debit(j, k, o)),
        refund: (j, k, o) => base.c.ledger.refund(j, k, o),
      },
    };
    const b = await rig.boot(env, {
      turnstile: spies.turnstile,
      moderator: spies.moderator,
      ledger: spies.ledger,
      llmFactory: holdLlm(base.c, hold),
    });
    return { b, spies, hold };
  }

  it("a second submit while the first is running is a 429 JOB_IN_PROGRESS before moderation, intent and quota", async () => {
    const { b, spies, hold } = await held();
    const first = await b.post(PROMPT);
    expect(first.status).toBe(202);
    await until(() => hold.waiting > 0, "the first job to reach the llm");
    spies.moderator.check.mockClear();
    spies.ledger.get.mockClear();
    spies.ledger.debit.mockClear();
    const decide = vi.spyOn(b.c.intent, "decide");
    const second = await b.post({ ...PROMPT, prompt: "Another topic entirely" });
    expect(second.status).toBe(429);
    expect(await codeOf(second)).toBe("JOB_IN_PROGRESS");
    expect(spies.moderator.check).not.toHaveBeenCalled();
    expect(decide).not.toHaveBeenCalled();
    expect(spies.ledger.get).not.toHaveBeenCalled();
    expect(spies.ledger.debit).not.toHaveBeenCalled();
    expect(await jobCount()).toBe(1);
    hold.open();
    await b.finish(first.json.job!.id);
    await b.c.orchestrator.drain();
    const third = await b.post({ ...PROMPT, prompt: "Another topic entirely" });
    expect(third.status).toBe(202);
    await b.finish(third.json.job!.id);
  });

  it("parallel submits by one user start one job and make one moderation and one intent call", async () => {
    const { b, spies, hold } = await held();
    const decide = vi.spyOn(b.c.intent, "decide");
    const results = await Promise.all(Array.from({ length: 4 }, () => b.post(PROMPT)));
    expect(results.map((r) => r.status).sort()).toEqual([202, 429, 429, 429]);
    expect(spies.moderator.check).toHaveBeenCalledTimes(1);
    expect(decide).toHaveBeenCalledTimes(1);
    hold.open();
    await b.finish(results.find((r) => r.status === 202)!.json.job!.id);
  });

  it("another user is not blocked by someone else's running job", async () => {
    const { b, hold } = await held();
    const first = await b.post(PROMPT);
    expect(first.status).toBe(202);
    const other = await b.post(PROMPT, await signUp(b, "other-user"));
    expect(other.status).toBe(202);
    hold.open();
    await b.finish(first.json.job!.id);
    await b.finish(other.json.job!.id);
  });

  it("admins are exempt from the limit", async () => {
    const { b, hold } = await held({ ADMIN_USER_IDS: TEST_USER });
    const first = await b.post(PROMPT);
    const second = await b.post({ ...PROMPT, prompt: "Another topic entirely" });
    expect(first.status).toBe(202);
    expect(second.status).toBe(202);
    hold.open();
    await b.finish(first.json.job!.id);
    await b.finish(second.json.job!.id);
  });
});
