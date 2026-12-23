import { count, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IntentInfo } from "../../../src/core/narration-mode";
import { jobs, quotaDebits } from "../../../src/server/db/schema";
import { makeRig, TEST_USER, type Booted, type Rig } from "../phase3/support";
import { boot5, seed } from "../phase5/support";
import { advanceUntil, fakeAbortTimeouts, sleepOrAbort } from "../../support/fake-timeouts";

let rig: Rig;
beforeEach(async () => {
  rig = await makeRig();
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await rig.cleanup();
});

const PROMPT = "Gokkusagi nasil olusur?";
const CACHED = "Fotosentez nasil calisir?";
const BODY = { prompt: PROMPT, language: "tr" } as const;

const PAID_INTENT: IntentInfo = { mode: "educational", prob: 0.9, model: "fake", ms: 0, costCr: 0.25 };

const debitRows = async (): Promise<number> =>
  (await rig.db.db.select({ n: count() }).from(quotaDebits).where(eq(quotaDebits.ownerId, TEST_USER)))[0]?.n ?? 0;

const jobRows = async (): Promise<number> =>
  (await rig.db.db.select({ n: count() }).from(jobs).where(eq(jobs.ownerId, TEST_USER)))[0]?.n ?? 0;

const messages = (b: Booted): string[] => b.logs.map((l) => (JSON.parse(l) as { msg: string }).msg);

async function send(b: Booted, body: unknown, signal?: AbortSignal): Promise<{ status: number; code: unknown }> {
  const res = await b.req("/api/jobs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });
  const json = (await res.json()) as { error?: { code?: string } };
  return { status: res.status, code: json.error?.code };
}

async function timedSend(b: Booted, body: unknown): Promise<{ status: number; code: unknown }> {
  let out: { status: number; code: unknown } | undefined;
  const p = send(b, body).then((r) => {
    out = r;
  });
  await advanceUntil(() => out !== undefined, 100, 120_000);
  await p;
  if (!out) throw new Error("the submit never answered");
  return out;
}

async function expectNextSubmitAccepted(b: Booted): Promise<void> {
  vi.useRealTimers();
  vi.restoreAllMocks();
  const next = await b.post(BODY);
  expect(next.status).toBe(202);
  expect((await b.finish(next.json.job!.id as string)).status).toBe("ready");
  await b.c.orchestrator.drain();
  expect(await debitRows()).toBe(1);
  expect(await rig.reservations()).toBe(0);
}

describe("POST /api/jobs cleanup after the submit deadline", () => {
  it("bills a completed paid intent decision exactly once when the deadline has passed", async () => {
    const b = await boot5(rig, { AKICI_PROMPT_CACHE: "0" });
    const commit = vi.spyOn(b.c.spend, "commit");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    fakeAbortTimeouts();
    vi.spyOn(b.c.intent, "decide").mockImplementation(async () => {
      await sleepOrAbort(25_000);
      return PAID_INTENT;
    });

    expect(await timedSend(b, BODY)).toEqual({ status: 503, code: "SERVICE_BUSY" });
    vi.useRealTimers();
    await b.c.orchestrator.drain();

    expect(commit).toHaveBeenCalledTimes(1);
    expect(commit.mock.calls[0]![0]).toMatch(/^intent:/);
    expect(commit.mock.calls[0]![1]).toMatchObject({ provider: "evren", cr: 0.25 });
    expect(messages(b)).not.toContain("intent.cost_unknown");
    expect(await debitRows()).toBe(0);
    expect(await jobRows()).toBe(0);
    await expectNextSubmitAccepted(b);
  });

  it("releases the per-user lock and logs an unknown cost when the deadline cuts off the intent call", async () => {
    const b = await boot5(rig, { AKICI_PROMPT_CACHE: "0" });
    const { createIntentRouter } = await import("../../../src/server/intent/router");
    const router = createIntentRouter({
      decider: { model: "slow", decide: () => new Promise<never>(() => undefined) },
      timeoutMs: 60_000,
      minConfidence: 0.5,
      logger: (await import("../../../src/server/adapters/log")).createLogger({ sink: (l) => b.logs.push(l) }),
      clock: { now: () => Date.now() },
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    fakeAbortTimeouts();
    vi.spyOn(b.c.intent, "decide").mockImplementation((prompt, signal) => router.decide(prompt, signal));

    expect(await timedSend(b, BODY)).toEqual({ status: 503, code: "SERVICE_BUSY" });
    const line = b.logs
      .map((l) => JSON.parse(l) as { level: string; msg: string })
      .find((l) => l.msg === "intent.cost_unknown");
    expect(line?.level).toBe("warn");
    expect(JSON.stringify(line)).not.toContain(PROMPT);
    await expectNextSubmitAccepted(b);
  });
});

describe("POST /api/jobs cleanup after a client abort", () => {
  it("leaves no spend reservation when the client aborts after a Gemini reservation", async () => {
    const b = await boot5(rig, { AKICI_PROMPT_CACHE: "0" });
    const ac = new AbortController();
    const real = b.c.spend.reserve.bind(b.c.spend);
    let held = -1;
    const reserve = vi.spyOn(b.c.spend, "reserve").mockImplementation(async (id, usd) => {
      await real(id, usd);
      held = await rig.reservations();
      ac.abort();
    });

    expect(await send(b, BODY, ac.signal)).toEqual({ status: 499, code: "CLIENT_CLOSED" });
    await b.c.orchestrator.drain();

    expect(reserve).toHaveBeenCalledTimes(1);
    expect(held).toBe(1);
    expect(await rig.reservations()).toBe(0);
    expect(await debitRows()).toBe(0);
    expect(await jobRows()).toBe(0);
    await expectNextSubmitAccepted(b);
  });

  it("does not debit a charged cache hit when the client aborts during the lookup", async () => {
    const b = await boot5(rig);
    const source = await seed(b, { prompt: CACHED, files: true });
    expect(b.c.cache.charge).toBeGreaterThan(0);
    const before = await b.c.ledger.get("system", TEST_USER);
    const ac = new AbortController();
    const real = b.c.jobStore.findReadyByPromptHash.bind(b.c.jobStore);
    const lookup = vi.spyOn(b.c.jobStore, "findReadyByPromptHash").mockImplementation(async (hash, version, voice) => {
      const found = await real(hash, version, voice);
      expect(found?.id).toBe(source.id);
      ac.abort();
      return found;
    });
    const debit = vi.spyOn(b.c.ledger, "debit");

    expect(await send(b, { prompt: CACHED, language: "tr" }, ac.signal)).toEqual({
      status: 499,
      code: "CLIENT_CLOSED",
    });

    expect(lookup).toHaveBeenCalledTimes(1);
    expect(debit).not.toHaveBeenCalled();
    expect(await debitRows()).toBe(0);
    expect(await b.c.ledger.get("system", TEST_USER)).toBe(before);
    vi.restoreAllMocks();
    const next = await b.post({ prompt: CACHED, language: "tr" });
    expect(next.json.cacheMode).toBe("hit");
    expect(await b.c.ledger.get("system", TEST_USER)).toBe(before - 1);
  });
});
