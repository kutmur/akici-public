import { count } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { istanbulDay } from "../../../src/core/day";
import { jobs } from "../../../src/server/db/schema";
import { makeRig, until, type Rig } from "../phase3/support";
import { boot5, promptHash, PROMPT_VERSION, seed, setLimiter } from "./support";

let rig: Rig;
beforeEach(async () => {
  rig = await makeRig();
});
afterEach(() => rig.cleanup());

const PROMPT_TEXT = "Fotosentez nasil calisir?";
const rows = async (): Promise<number> => (await rig.db.db.select({ n: count() }).from(jobs))[0]?.n ?? 0;

describe("POST /api/jobs cache paths", () => {
  it("same voice: a hit returns the slug, creates no row and charges the configured one credit", async () => {
    const b = await boot5(rig);
    const src = await seed(b, { prompt: PROMPT_TEXT, voice: "ece", files: true });
    const before = await rows();
    const remaining = await b.c.ledger.get("system", "tester");
    const r = await b.post({ prompt: `  fotosentez   nasil calisir.  `, language: "tr" });
    expect(r.status).toBe(202);
    expect(r.json.cached).toBe(true);
    expect(r.json.cacheMode).toBe("hit");
    expect(r.json.slug).toBe(src.slug);
    expect(r.json.job).toBeUndefined();
    expect(await rows()).toBe(before);
    expect(b.c.repository.list()).toHaveLength(0);
    expect(await b.c.ledger.get("system", "tester")).toBe(remaining - 1);
  });

  it("keys the cache by the requested model: another model misses, the same model hits", async () => {
    const b = await boot5(rig);
    const plain = await seed(b, { prompt: PROMPT_TEXT, voice: "ece", files: true });
    const glm = await seed(b, {
      prompt: PROMPT_TEXT,
      voice: "ece",
      files: true,
      promptVersion: `${PROMPT_VERSION}:glm-5.3`,
    });
    const gemini = await b.post({ prompt: PROMPT_TEXT, language: "tr", model: "gemini-3.6-flash" });
    expect(gemini.json.slug).toBe(plain.slug);
    const same = await b.post({ prompt: PROMPT_TEXT, language: "tr", model: "glm-5.3" });
    expect(same.json.cacheMode).toBe("hit");
    expect(same.json.slug).toBe(glm.slug);
    const other = await b.post({ prompt: PROMPT_TEXT, language: "tr", model: "qwen3.8-flash-next" });
    expect(other.json.cached).toBeUndefined();
    expect(other.json.job?.id).toBeTruthy();
    await b.finish(other.json.job!.id as string);
    await b.c.orchestrator.drain();
    expect((await b.c.jobStore.get(other.json.job!.id as string))?.promptVersion).toBe(
      `${PROMPT_VERSION}:qwen3.8-flash-next`,
    );
  });

  it("voice defaults to ece and an unknown voice is a 400 INVALID_INPUT", async () => {
    const b = await boot5(rig);
    await seed(b, { prompt: PROMPT_TEXT, voice: "ece" });
    expect((await b.post({ prompt: PROMPT_TEXT, language: "tr" })).json.cacheMode).toBe("hit");
    const bad = await b.post({ prompt: PROMPT_TEXT, language: "tr", voice: "bogus" });
    expect(bad.status).toBe(400);
    expect((bad.json.error as { code: string }).code).toBe("INVALID_INPUT");
  });

  it("other voice: a TTS-only cache job that debits one credit keyed by its job id", async () => {
    const base = await boot5(rig);
    const debit = vi.fn((j: string, k?: "system", o?: string | null) => base.c.ledger.debit(j, k, o));
    const b = await boot5(
      rig,
      {},
      {
        ledger: {
          ...base.c.ledger,
          get: base.c.ledger.get.bind(base.c.ledger),
          refund: base.c.ledger.refund.bind(base.c.ledger),
          debit,
        },
      },
    );
    const src = await seed(b, { prompt: PROMPT_TEXT, voice: "ece", files: true });
    const before = await b.c.ledger.get("system", "tester");
    const r = await b.post({ prompt: PROMPT_TEXT, language: "tr", voice: "kaan" });
    expect(r.json.balance).toBe(before - 1);
    expect(await b.c.ledger.get("system", "tester")).toBe(before - 1);
    expect(debit).toHaveBeenCalledTimes(1);
    expect(debit).toHaveBeenCalledWith(r.json.job!.id, "system", "tester");
    expect(r.status).toBe(202);
    expect(r.json.cacheMode).toBe("voice");
    expect(r.json.cached).toBe(true);
    expect(r.json.slug).toBe(src.slug);
    const id = r.json.job?.id;
    expect(id).toBeTruthy();
    await b.finish(id as string);
    await b.c.orchestrator.drain();
    const row = await b.c.jobStore.get(id as string);
    expect(row?.quotaKind).toBe("cache");
    expect(row?.voice).toBe("kaan");
    expect(row?.cacheSourceJobId).toBe(src.id);
    expect(row?.promptVersion).toBe(PROMPT_VERSION);

    expect(
      await b.c.jobStore.countToday({
        ownerId: "tester",
        quotaKind: "system",
        day: istanbulDay(new Date()),
      }),
    ).toBe(1);
  });

  it("other voice: a failed cache job refunds its credit", async () => {
    const b = await boot5(rig);
    await seed(b, { prompt: PROMPT_TEXT, voice: "ece" });
    const before = await b.c.ledger.get("system", "tester");
    const r = await b.post({ prompt: PROMPT_TEXT, language: "tr", voice: "kaan" });
    expect(r.json.cacheMode).toBe("voice");
    const job = await b.finish(r.json.job!.id as string);
    expect(job.status).toBe("failed");
    await b.c.orchestrator.drain();
    await until(async () => (await b.c.ledger.get("system", "tester")) === before, "the cache-voice refund");
  });

  it("other voice: without a credit the cache job is a 403 and nothing is queued", async () => {
    const b = await boot5(rig, { QUOTA_DAILY: "0", AKICI_CACHE_CHARGE: "0" });
    await seed(b, { prompt: PROMPT_TEXT, voice: "ece", files: true });
    const before = await rows();
    const r = await b.post({ prompt: PROMPT_TEXT, language: "tr", voice: "kaan" });
    expect(r.status).toBe(403);
    expect((r.json.error as { code: string }).code).toBe("INSUFFICIENT_CREDITS");
    expect(await rows()).toBe(before);
    expect(b.c.repository.list()).toHaveLength(0);
  });

  it("other voice: its own per-user rate limit applies", async () => {
    const b = await boot5(rig);
    setLimiter(b.c, "cacheVoice", 1);
    await seed(b, { prompt: PROMPT_TEXT, voice: "ece" });
    const first = await b.post({ prompt: PROMPT_TEXT, language: "tr", voice: "kaan" });
    expect(first.status).toBe(202);
    await b.finish(first.json.job!.id as string);
    await b.c.orchestrator.drain();
    const second = await b.post({ prompt: PROMPT_TEXT, language: "tr", voice: "deniz" });
    expect(second.status).toBe(429);
    expect((second.json.error as { code: string }).code).toBe("RATE_LIMITED");
  });

  it("other voice: the CR spend cap still applies", async () => {
    const b = await boot5(rig);
    await seed(b, { prompt: PROMPT_TEXT, voice: "ece" });
    const spend = { ...b.c.spend, remaining: async () => ({ usd: 10, cr: 0, day: "2026-01-01" }) };
    const capped = await boot5(rig, {}, { spend });
    const r = await capped.post({ prompt: PROMPT_TEXT, language: "tr", voice: "kaan" });
    expect(r.status).toBe(503);
    expect((r.json.error as { capacity?: string }).capacity).toBe("cr");
  });

  it("forceNew: a normal job that uses the quota", async () => {
    const b = await boot5(rig);
    await seed(b, { prompt: PROMPT_TEXT, voice: "ece" });
    const before = await b.c.ledger.get("system", "tester");
    const r = await b.post({ prompt: PROMPT_TEXT, language: "tr", forceNew: true });
    expect(r.status).toBe(202);
    expect(r.json.cached).toBeUndefined();
    const id = r.json.job?.id as string;
    await b.finish(id);
    await b.c.orchestrator.drain();
    expect((await b.c.jobStore.get(id))?.quotaKind).toBe("system");
    expect(await b.c.ledger.get("system", "tester")).toBe(before - 1);
  });

  it("a miss starts a normal public job with the requested voice", async () => {
    const b = await boot5(rig);
    const r = await b.post({ prompt: "Tamamen yeni bir konu", language: "tr", voice: "emre" });
    const id = r.json.job?.id as string;
    await b.finish(id);
    await b.c.orchestrator.drain();
    const row = await b.c.jobStore.get(id);
    expect(row?.voice).toBe("emre");
    expect(row?.visibility).toBe("public");
    expect(row?.promptNormHash ?? promptHash("Tamamen yeni bir konu")).toBe(promptHash("Tamamen yeni bir konu"));
  });

  it("unlisted, unreviewed and old-version rows are never reused", async () => {
    const b = await boot5(rig);
    await seed(b, { prompt: PROMPT_TEXT, visibility: "unlisted" });
    await seed(b, { prompt: PROMPT_TEXT, moderation: "pending" });
    await seed(b, { prompt: PROMPT_TEXT, promptVersion: "v1" });
    const r = await b.post({ prompt: PROMPT_TEXT, language: "tr" });
    expect(r.json.cached).toBeUndefined();
    await b.finish(r.json.job?.id as string);
  });
});
