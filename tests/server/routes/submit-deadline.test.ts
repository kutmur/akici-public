import { count, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { jobs, quotaDebits } from "../../../src/server/db/schema";
import { Hold, holdLlm, makeRig, TEST_USER, type Booted, type Rig } from "../phase3/support";
import { boot5, seed } from "../phase5/support";
import { advanceUntil, fakeAbortTimeouts, sleepOrAbort } from "../../support/fake-timeouts";
import type { IntentInfo } from "../../../src/core/narration-mode";

let rig: Rig;
beforeEach(async () => {
  rig = await makeRig();
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await rig.cleanup();
});

const CACHED = "Fotosentez nasil calisir?";
const OTHER = "Gokkusagi nasil olusur?";
const EXPLAINER = '<item anchor="a" title="T" text="d"></item><say lang="en-US" title="T" text="[Hi](#a) there."/>';

const debitRows = async (ownerId: string): Promise<number> =>
  (await rig.db.db.select({ n: count() }).from(quotaDebits).where(eq(quotaDebits.ownerId, ownerId)))[0]?.n ?? 0;

const jobRows = async (ownerId: string): Promise<number> =>
  (await rig.db.db.select({ n: count() }).from(jobs).where(eq(jobs.ownerId, ownerId)))[0]?.n ?? 0;

const SUBMIT_DEADLINE_MS = 20_000;

const FALLBACK_INTENT: IntentInfo = {
  mode: "educational",
  prob: 0,
  model: "fake",
  ms: 0,
  costCr: 0,
  fallback: "timeout",
};

interface Timed {
  status: number;
  code: unknown;
  elapsedMs: number;
}

async function timedPost(b: Booted, body: unknown): Promise<Timed> {
  const started = Date.now();
  let out: Timed | undefined;
  const p = b
    .req("/api/jobs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
    .then(async (res) => {
      const elapsedMs = Date.now() - started;
      const json = (await res.json()) as { error?: { code?: string } };
      out = { status: res.status, code: json.error?.code, elapsedMs };
    });
  await advanceUntil(() => out !== undefined, 100, 120_000);
  await p;
  if (!out) throw new Error("the submit never answered");
  return out;
}

async function postWithSignal(b: Booted, body: unknown, signal: AbortSignal): Promise<number> {
  const res = await b.req("/api/jobs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  return res.status;
}

describe("POST /api/jobs with an aborted request signal", () => {
  it("does not debit or create a job when the client aborts during moderation", async () => {
    const b = await boot5(rig, { AKICI_PROMPT_CACHE: "0" });
    const before = await b.c.ledger.get("system", TEST_USER);
    const ac = new AbortController();
    const check = vi.spyOn(b.c.moderator, "check").mockImplementation(async () => {
      ac.abort();
      return { status: "passed" };
    });
    const status = await postWithSignal(b, { prompt: OTHER, language: "tr" }, ac.signal);
    expect(status).toBe(499);
    expect(check).toHaveBeenCalledTimes(1);
    await b.c.orchestrator.drain();
    expect(await debitRows(TEST_USER)).toBe(0);
    expect(await jobRows(TEST_USER)).toBe(0);
    expect(b.c.repository.list()).toEqual([]);
    expect(await b.c.ledger.get("system", TEST_USER)).toBe(before);
  });

  it("does not debit or create a job when the client aborts during the intent decision", async () => {
    const b = await boot5(rig, { AKICI_PROMPT_CACHE: "0" });
    const before = await b.c.ledger.get("system", TEST_USER);
    const ac = new AbortController();
    const real = b.c.intent.decide.bind(b.c.intent);
    vi.spyOn(b.c.intent, "decide").mockImplementation(async (prompt, signal) => {
      const info = await real(prompt, signal);
      ac.abort();
      return info;
    });
    const status = await postWithSignal(b, { prompt: OTHER, language: "tr" }, ac.signal);
    expect(status).toBe(499);
    await b.c.orchestrator.drain();
    expect(await debitRows(TEST_USER)).toBe(0);
    expect(await jobRows(TEST_USER)).toBe(0);
    expect(b.c.repository.list()).toEqual([]);
    expect(await b.c.ledger.get("system", TEST_USER)).toBe(before);
  });

  it("does not debit or create a cache voice copy when the client aborts before the copy debit", async () => {
    const b = await boot5(rig);
    const source = await seed(b, { prompt: CACHED, files: true });
    await b.c.storage.put(`jobs/${source.id}/explainer.xml`, new TextEncoder().encode(EXPLAINER), {
      contentType: "application/xml",
      visibility: "private",
    });
    const before = await b.c.ledger.get("system", TEST_USER);
    const ownedBefore = await jobRows(TEST_USER);
    const ac = new AbortController();
    vi.spyOn(b.c.moderator, "check").mockImplementation(async () => {
      ac.abort();
      return { status: "passed" };
    });
    const status = await postWithSignal(b, { prompt: CACHED, language: "tr", voice: "kaan" }, ac.signal);
    expect(status).toBe(499);
    await b.c.orchestrator.drain();
    expect(await debitRows(TEST_USER)).toBe(0);
    expect(await jobRows(TEST_USER)).toBe(ownedBefore);
    expect(await b.c.jobStore.listCopyIds(source.id)).toEqual([]);
    expect(b.c.repository.list()).toEqual([]);
    expect(await b.c.ledger.get("system", TEST_USER)).toBe(before);
  });
});

describe("POST /api/jobs submit deadline over moderation and intent", () => {
  it("answers 503 SERVICE_BUSY at about 20s with no debit and no job when moderation and intent are slow", async () => {
    const b = await boot5(rig, { AKICI_PROMPT_CACHE: "0" });
    const before = await b.c.ledger.get("system", TEST_USER);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    fakeAbortTimeouts();
    vi.spyOn(b.c.moderator, "check").mockImplementation(async (_text, signal) => {
      await sleepOrAbort(12_000, signal);
      return { status: "passed" };
    });
    const decide = vi.spyOn(b.c.intent, "decide").mockImplementation(async (_prompt, signal) => {
      await sleepOrAbort(12_000, signal).catch(() => undefined);
      return FALLBACK_INTENT;
    });

    const r = await timedPost(b, { prompt: OTHER, language: "tr" });
    expect(r.status).toBe(503);
    expect(r.code).toBe("SERVICE_BUSY");
    expect(r.elapsedMs).toBeGreaterThanOrEqual(SUBMIT_DEADLINE_MS);
    expect(r.elapsedMs).toBeLessThanOrEqual(SUBMIT_DEADLINE_MS + 500);
    expect(decide).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
    await b.c.orchestrator.drain();
    expect(await debitRows(TEST_USER)).toBe(0);
    expect(await jobRows(TEST_USER)).toBe(0);
    expect(b.c.repository.list()).toEqual([]);
    expect(await b.c.ledger.get("system", TEST_USER)).toBe(before);
    expect(b.logs.some((l) => (JSON.parse(l) as { msg: string }).msg === "job.submit_deadline")).toBe(true);
  });

  it("answers 503 SERVICE_BUSY at the deadline when moderation alone outlasts it", async () => {
    const b = await boot5(rig, { AKICI_PROMPT_CACHE: "0" });
    const before = await b.c.ledger.get("system", TEST_USER);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    fakeAbortTimeouts();
    vi.spyOn(b.c.moderator, "check").mockImplementation(async (_text, signal) => {
      await sleepOrAbort(60_000, signal).catch(() => undefined);
      return { status: "unavailable" };
    });
    const decide = vi.spyOn(b.c.intent, "decide");

    const r = await timedPost(b, { prompt: OTHER, language: "tr" });
    expect(r.status).toBe(503);
    expect(r.code).toBe("SERVICE_BUSY");
    expect(r.elapsedMs).toBeGreaterThanOrEqual(SUBMIT_DEADLINE_MS);
    expect(r.elapsedMs).toBeLessThanOrEqual(SUBMIT_DEADLINE_MS + 500);
    expect(decide).not.toHaveBeenCalled();
    vi.useRealTimers();
    await b.c.orchestrator.drain();
    expect(await debitRows(TEST_USER)).toBe(0);
    expect(await jobRows(TEST_USER)).toBe(0);
    expect(await b.c.ledger.get("system", TEST_USER)).toBe(before);
  });

  it("still accepts a submit whose moderation and intent finish just inside the deadline", async () => {
    const base = await boot5(rig, { AKICI_PROMPT_CACHE: "0" });
    const hold = new Hold();
    const b = await boot5(rig, { AKICI_PROMPT_CACHE: "0" }, { llmFactory: holdLlm(base.c, hold) });
    const before = await b.c.ledger.get("system", TEST_USER);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    fakeAbortTimeouts();
    vi.spyOn(b.c.moderator, "check").mockImplementation(async (_text, signal) => {
      await sleepOrAbort(9_000, signal);
      return { status: "passed" };
    });
    vi.spyOn(b.c.intent, "decide").mockImplementation(async (_prompt, signal) => {
      await sleepOrAbort(9_000, signal);
      return { ...FALLBACK_INTENT, prob: 0.9, fallback: undefined };
    });

    const r = await timedPost(b, { prompt: OTHER, language: "tr" });
    expect(r.status).toBe(202);
    expect(r.elapsedMs).toBeLessThan(SUBMIT_DEADLINE_MS);
    await advanceUntil(() => hold.waiting > 0, 10, 1_000);
    vi.useRealTimers();
    vi.restoreAllMocks();
    expect(hold.waiting).toBe(1);
    expect(await debitRows(TEST_USER)).toBe(1);
    expect(await b.c.ledger.get("system", TEST_USER)).toBe(before - 1);
    const [job] = b.c.repository.list();
    hold.open();
    expect((await b.finish(job!.id)).status).toBe("ready");
  });
});
