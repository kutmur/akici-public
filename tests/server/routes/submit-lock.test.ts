import { count, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { quotaDebits } from "../../../src/server/db/schema";
import { QueueClosedError, QueueFullError } from "../../../src/server/pipeline/errors";
import { Hold, holdLlm, makeRig, until, TEST_USER, type Booted, type Rig } from "../phase3/support";
import { boot5, seed, signUp } from "../phase5/support";

let rig: Rig;
beforeEach(async () => {
  rig = await makeRig();
});
afterEach(() => rig.cleanup());

const CACHED = "Fotosentez nasil calisir?";
const OTHER = "Gokkusagi nasil olusur?";

const codeOf = (res: { json: Record<string, unknown> }): unknown =>
  (res.json.error as { code?: string } | undefined)?.code;

const debitRows = async (ownerId: string): Promise<number> =>
  (await rig.db.db.select({ n: count() }).from(quotaDebits).where(eq(quotaDebits.ownerId, ownerId)))[0]?.n ?? 0;

async function heldBoot(env: Record<string, string> = {}, maxConcurrent?: number): Promise<{ b: Booted; hold: Hold }> {
  const base = await boot5(rig, env);
  const hold = new Hold();
  const b = await boot5(rig, env, {
    llmFactory: holdLlm(base.c, hold),
    ...(maxConcurrent !== undefined ? { maxConcurrent } : {}),
  });
  return { b, hold };
}

describe("POST /api/jobs per-user submit lock release", () => {
  it("releases the lock when moderation throws so the same user's next submit proceeds", async () => {
    const b = await boot5(rig, { AKICI_PROMPT_CACHE: "0" });
    const check = vi.spyOn(b.c.moderator, "check").mockRejectedValueOnce(new Error("moderator exploded"));
    const first = await b.post({ prompt: OTHER, language: "tr" });
    expect(first.status).toBeGreaterThanOrEqual(500);
    expect(await debitRows(TEST_USER)).toBe(0);
    const second = await b.post({ prompt: OTHER, language: "tr" });
    expect(second.status).toBe(202);
    expect(codeOf(second)).toBeUndefined();
    expect(check).toHaveBeenCalledTimes(2);
    await b.finish(second.json.job!.id);
  });

  it("releases the lock when the intent decision throws so the same user's next submit proceeds", async () => {
    const b = await boot5(rig, { AKICI_PROMPT_CACHE: "0" });
    const decide = vi.spyOn(b.c.intent, "decide").mockRejectedValueOnce(new Error("intent exploded"));
    const first = await b.post({ prompt: OTHER, language: "tr" });
    expect(first.status).toBeGreaterThanOrEqual(500);
    expect(await debitRows(TEST_USER)).toBe(0);
    const second = await b.post({ prompt: OTHER, language: "tr" });
    expect(second.status).toBe(202);
    expect(codeOf(second)).toBeUndefined();
    expect(decide).toHaveBeenCalledTimes(2);
    await b.finish(second.json.job!.id);
  });
});

describe("POST /api/jobs cache-voice enqueue failures", () => {
  const cases = [
    { name: "a full queue is a 429 QUEUE_FULL", error: new QueueFullError(), status: 429, code: "QUEUE_FULL" },
    {
      name: "a closed queue is a 503 QUEUE_CLOSED",
      error: new QueueClosedError(),
      status: 503,
      code: "QUEUE_CLOSED",
    },
  ] as const;

  for (const tc of cases) {
    it(`${tc.name}, restores the balance and leaves no debit row`, async () => {
      const b = await boot5(rig);
      await seed(b, { prompt: CACHED, voice: "ece", files: true });
      const before = await b.c.ledger.get("system", TEST_USER);
      const submit = vi.spyOn(b.c.orchestrator, "submitFromCache").mockImplementation(() => {
        throw tc.error;
      });
      const r = await b.post({ prompt: CACHED, language: "tr", voice: "kaan" });
      expect(submit).toHaveBeenCalledTimes(1);
      expect(r.status).toBe(tc.status);
      expect(codeOf(r)).toBe(tc.code);
      expect(await b.c.ledger.get("system", TEST_USER)).toBe(before);
      expect(await debitRows(TEST_USER)).toBe(0);
      expect(b.c.repository.list()).toHaveLength(0);
    });
  }
});

describe("POST /api/jobs active job and the cache", () => {
  it("a cache-voice request while the user's job runs is a 429 JOB_IN_PROGRESS with no debit", async () => {
    const { b, hold } = await heldBoot();
    await seed(b, { prompt: CACHED, voice: "ece", files: true });
    const running = await b.post({ prompt: OTHER, language: "tr" });
    expect(running.status).toBe(202);
    expect(running.json.cached).toBeUndefined();
    await until(() => hold.waiting > 0, "the running job to reach the llm");
    const balance = await b.c.ledger.get("system", TEST_USER);
    const debits = await debitRows(TEST_USER);
    const voice = await b.post({ prompt: CACHED, language: "tr", voice: "kaan" });
    expect(voice.status).toBe(429);
    expect(codeOf(voice)).toBe("JOB_IN_PROGRESS");
    expect(await b.c.ledger.get("system", TEST_USER)).toBe(balance);
    expect(await debitRows(TEST_USER)).toBe(debits);
    expect(b.c.repository.list()).toHaveLength(1);
    hold.open();
    await b.finish(running.json.job!.id);
  });

  it("an exact cache hit is still served while the user's job runs, without creating a job", async () => {
    const { b, hold } = await heldBoot();
    const src = await seed(b, { prompt: CACHED, voice: "ece", files: true });
    const running = await b.post({ prompt: OTHER, language: "tr" });
    expect(running.status).toBe(202);
    await until(() => hold.waiting > 0, "the running job to reach the llm");
    const hit = await b.post({ prompt: CACHED, language: "tr", voice: "ece" });
    expect(hit.status).toBe(202);
    expect(codeOf(hit)).toBeUndefined();
    expect(hit.json.cached).toBe(true);
    expect(hit.json.cacheMode).toBe("hit");
    expect(hit.json.slug).toBe(src.slug);
    expect(b.c.repository.list()).toHaveLength(1);
    hold.open();
    await b.finish(running.json.job!.id);
  });
});

describe("POST /api/jobs active job when no cache hit is possible", () => {
  const variants = [
    { name: "forceNew with the cache on", env: {}, body: { forceNew: true } },
    { name: "the cache off", env: { AKICI_PROMPT_CACHE: "0" }, body: {} },
  ] as const;

  for (const v of variants) {
    it(`${v.name}: a submit while the user's job runs is a 429 JOB_IN_PROGRESS without moderation or intent`, async () => {
      const { b, hold } = await heldBoot(v.env);
      await seed(b, { prompt: CACHED, voice: "ece", files: true });
      const running = await b.post({ prompt: OTHER, language: "tr" });
      expect(running.status).toBe(202);
      await until(() => hold.waiting > 0, "the running job to reach the llm");
      const check = vi.spyOn(b.c.moderator, "check");
      const decide = vi.spyOn(b.c.intent, "decide");
      const balance = await b.c.ledger.get("system", TEST_USER);
      const debits = await debitRows(TEST_USER);
      const again = await b.post({ prompt: CACHED, language: "tr", voice: "ece", ...v.body });
      expect(again.status).toBe(429);
      expect(codeOf(again)).toBe("JOB_IN_PROGRESS");
      expect(check).not.toHaveBeenCalled();
      expect(decide).not.toHaveBeenCalled();
      expect(await b.c.ledger.get("system", TEST_USER)).toBe(balance);
      expect(await debitRows(TEST_USER)).toBe(debits);
      expect(b.c.repository.list()).toHaveLength(1);
      hold.open();
      await b.finish(running.json.job!.id);
    });
  }
});

describe("POST /api/jobs queued job counts as active", () => {
  it("a job waiting behind another user's running job blocks the owner's next submit with 429", async () => {
    const { b, hold } = await heldBoot({ AKICI_PROMPT_CACHE: "0" }, 1);
    const other = await signUp(b, "other-user");
    const blocker = await b.post({ prompt: OTHER, language: "tr" }, other);
    expect(blocker.status).toBe(202);
    await until(() => hold.waiting > 0, "the other user's job to hold the worker");
    const queued = await b.post({ prompt: CACHED, language: "tr" });
    expect(queued.status).toBe(202);
    expect(b.c.repository.get(queued.json.job!.id)?.status).toBe("queued");
    expect(hold.waiting).toBe(1);
    const balance = await b.c.ledger.get("system", TEST_USER);
    const again = await b.post({ prompt: "Ay neden evre degistirir?", language: "tr" });
    expect(again.status).toBe(429);
    expect(codeOf(again)).toBe("JOB_IN_PROGRESS");
    expect(await b.c.ledger.get("system", TEST_USER)).toBe(balance);
    hold.open();
    await b.finish(blocker.json.job!.id);
    await b.finish(queued.json.job!.id);
  });
});
