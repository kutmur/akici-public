import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Job, JobCost, LogFields, Logger } from "../../../src/core/ports";
import { FakeClock } from "../../../src/server/adapters/clock";
import { PROMPT_VERSION } from "../../../src/core/prompt-hash";
import { isUniqueViolation, newSlug, PgJobStore, promptHash } from "../../../src/server/db/adapters/job-store";
import type { DbHandle } from "../../../src/server/db/client";
import { jobs } from "../../../src/server/db/schema";
import { describeDrivers, seedUser, type TestDb } from "./pg-factory";

let h: DbHandle;
let store: PgJobStore;
const clock = new FakeClock(Date.parse("2026-12-06T10:00:00Z"));

function mkJob(over: Partial<Job> & { prompt?: string } = {}): Job {
  const { prompt, ...rest } = over;
  return {
    id: randomUUID(),
    input: { prompt: prompt ?? "Explain TCP", language: "auto" },
    status: "queued",
    createdAt: clock.now(),
    updatedAt: clock.now(),
    ...rest,
  };
}
const SYS = { quotaKind: "system" } as const;
const SYS_PASSED = { quotaKind: "system", moderationStatus: "passed" } as const;

const cost: JobCost = {
  llmProvider: "gemini",
  llmModel: "gemini-x",
  ttsProvider: "azure",
  usedFallback: true,
  inputTok: 100,
  outputTok: 50,
  cachedTok: 0,
  thoughtTok: 0,
  costUsd: 0.012345,
  costCr: 1.5,
  ttsSeconds: 12.5,
  attempts: [],
};

describe("helpers", () => {
  it("promptHash normalizes case and whitespace", () => {
    expect(promptHash("  Hello   WORLD ")).toBe(promptHash("hello world"));
    expect(promptHash("a")).not.toBe(promptHash("b"));
  });
  it("newSlug is base62 of the requested length", () => {
    const s = newSlug();
    expect(s).toMatch(/^[0-9A-Za-z]{12}$/);
    expect(newSlug()).not.toBe(s);
  });
  it("isUniqueViolation sees wrapped codes", () => {
    expect(isUniqueViolation({ code: "23505" })).toBe(true);
    expect(isUniqueViolation({ cause: { code: "23505" } })).toBe(true);
    expect(isUniqueViolation(new Error("x"))).toBe(false);
  });
});

describeDrivers("PgJobStore", (driver) => {
  let t: TestDb;
  beforeAll(async () => {
    t = await driver.create();
    h = t.handle;
    store = new PgJobStore(h.db);
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    await h.db.delete(jobs);
  });

  it("inserts and gets a queued job", async () => {
    const j = mkJob({ input: { prompt: "Hi", language: "tr" } });
    await store.insert(j, SYS);
    const got = await store.get(j.id);
    expect(got).toMatchObject({
      id: j.id,
      input: { prompt: "Hi", language: "tr" },
      status: "queued",
      createdAt: j.createdAt,
      updatedAt: j.updatedAt,
      quotaKind: "system",
      ownerId: null,
      promptNormHash: promptHash("Hi"),
    });
    expect(got?.cost).toBeUndefined();
    expect(await store.get(randomUUID())).toBeNull();
  });

  it("flags a legacy byok row so recovery can refuse it", async () => {
    const legacy = mkJob();
    const plain = mkJob();
    await store.insert(legacy, SYS);
    await store.insert(plain, SYS);
    await h.db.update(jobs).set({ quotaKind: "byok" }).where(eqId(legacy.id));
    const got = await store.get(legacy.id);
    expect(got?.quotaKind).toBe("system");
    expect(got?.legacyByok).toBe(true);
    expect((await store.get(plain.id))?.legacyByok).toBeUndefined();
  });

  it("stores a short slug and timestamps", async () => {
    const j = mkJob();
    await store.insert(j, SYS);
    const r = await h.db.select().from(jobs);
    expect(r[0]?.slug).toMatch(/^[0-9A-Za-z]{12}$/);
    expect(r[0]?.startedAt).toBeNull();
    expect(r[0]?.finishedAt).toBeNull();
  });

  it("updates partially: progress, started_at and finished_at", async () => {
    const j = mkJob();
    await store.insert(j, SYS);
    clock.advance(1000);
    await store.update(j.id, { status: "llm", progress: { stage: "llm", detail: "x" }, updatedAt: clock.now() });
    let row = (await h.db.select().from(jobs))[0];
    expect(row?.startedAt?.getTime()).toBe(clock.now());
    expect(row?.finishedAt).toBeNull();
    clock.advance(1000);
    await store.update(j.id, { status: "tts", updatedAt: clock.now() });
    row = (await h.db.select().from(jobs))[0];
    expect(row?.startedAt?.getTime()).toBe(clock.now() - 1000);
    clock.advance(1000);
    await store.update(j.id, {
      status: "ready",
      title: "T",
      durationS: 42.5,
      artifactPrefix: "jobs/x",
      cost,
      updatedAt: clock.now(),
    });
    const got = await store.get(j.id);
    expect(got).toMatchObject({ status: "ready", title: "T", durationS: 42.5, artifactPrefix: "jobs/x" });
    expect(got?.progress).toEqual({ stage: "llm", detail: "x" });
    expect(got?.cost).toEqual(cost);
    row = (await h.db.select().from(jobs))[0];
    expect(row?.finishedAt?.getTime()).toBe(clock.now());
  });

  it("stores errors as json plus error_code", async () => {
    const j = mkJob();
    await store.insert(j, SYS);
    const error = { stage: "tts" as const, code: "TTS_UNAVAILABLE", message: "down" };
    await store.update(j.id, { status: "failed", error });
    const got = await store.get(j.id);
    expect(got?.error).toEqual(error);
    expect((await h.db.select().from(jobs))[0]?.errorCode).toBe("TTS_UNAVAILABLE");
  });

  it("update of a missing id is a no-op", async () => {
    await expect(store.update(randomUUID(), { status: "ready" })).resolves.toBeUndefined();
  });

  it("listNonTerminal excludes ready and failed", async () => {
    const [a, b, c, d] = [mkJob(), mkJob(), mkJob(), mkJob()] as [Job, Job, Job, Job];
    for (const j of [a, b, c, d]) await store.insert(j, SYS);
    await store.update(b.id, { status: "tts" });
    await store.update(c.id, { status: "ready" });
    await store.update(d.id, { status: "failed" });
    const ids = (await store.listNonTerminal()).map((j) => j.id).sort();
    expect(ids).toEqual([a.id, b.id].sort());
  });

  it("listReady is newest first, limited, and skips deleted", async () => {
    const made: Job[] = [];
    for (let i = 0; i < 4; i++) {
      clock.advance(1000);
      const j = mkJob();
      made.push(j);
      await store.insert(j, SYS_PASSED);
      await store.update(j.id, { status: "ready" });
    }
    await h.db.update(jobs).set({ deletedAt: new Date() }).where(eqId(made[3]!.id));
    const list = await store.listReady({ limit: 2 });
    expect(list.map((j) => j.id)).toEqual([made[2]!.id, made[1]!.id]);
  });

  it("listReady and the cache exclude pending, unavailable and flagged rows", async () => {
    const byStatus = new Map<string, Job>();
    for (const status of ["passed", "pending", "unavailable", "flagged"] as const) {
      const j = mkJob({ prompt: "gate me" });
      byStatus.set(status, j);
      await store.insert(j, { quotaKind: "system", moderationStatus: status });
      await store.update(j.id, { status: "ready" });
    }
    expect((await store.listReady({ limit: 10 })).map((j) => j.id)).toEqual([byStatus.get("passed")!.id]);
    expect((await store.findReadyByPromptHash(promptHash("gate me"), PROMPT_VERSION, "ece"))?.id).toBe(
      byStatus.get("passed")!.id,
    );
    await h.db
      .update(jobs)
      .set({ moderationStatus: "pending" })
      .where(eqId(byStatus.get("passed")!.id));
    expect(await store.listReady({ limit: 10 })).toEqual([]);
    expect(await store.findReadyByPromptHash(promptHash("gate me"), PROMPT_VERSION, "ece")).toBeNull();
    await h.db
      .update(jobs)
      .set({ moderationStatus: "passed", visibility: "private" })
      .where(eqId(byStatus.get("passed")!.id));
    expect(await store.listReady({ limit: 10 })).toEqual([]);
  });

  describe("findReadyByPromptHash", () => {
    const find = (p: string) => store.findReadyByPromptHash(promptHash(p), PROMPT_VERSION, "ece");

    it("finds a ready public job, preferring the newest", async () => {
      const older = mkJob({ prompt: "cache me" });
      clock.advance(1000);
      const newer = mkJob({ prompt: "  CACHE   me " });
      for (const j of [older, newer]) {
        await store.insert(j, SYS_PASSED);
        await store.update(j.id, { status: "ready" });
      }
      expect((await find("cache me"))?.id).toBe(newer.id);
    });

    it("ignores unfinished, deleted, private, rejected and other voice/version", async () => {
      const j = mkJob({ prompt: "p" });
      await store.insert(j, SYS_PASSED);
      expect(await find("p")).toBeNull();
      await store.update(j.id, { status: "ready" });
      expect(await find("p")).not.toBeNull();
      expect(await store.findReadyByPromptHash(promptHash("p"), "v1", "ece")).toBeNull();
      expect(await store.findReadyByPromptHash(promptHash("p"), PROMPT_VERSION, "other")).toBeNull();
      await h.db.update(jobs).set({ visibility: "private" }).where(eqId(j.id));
      expect(await find("p")).toBeNull();
      await h.db.update(jobs).set({ visibility: "public", moderationStatus: "rejected" }).where(eqId(j.id));
      expect(await find("p")).toBeNull();
      await h.db.update(jobs).set({ moderationStatus: "passed" }).where(eqId(j.id));
      expect(await find("p")).not.toBeNull();
      await h.db.update(jobs).set({ deletedAt: new Date() }).where(eqId(j.id));
      expect(await find("p")).toBeNull();
    });
  });

  describe("countToday", () => {
    const day = "2026-12-06";
    const at = (iso: string) => Date.parse(iso);
    const count = (o: { ownerId?: string | null; quotaKind?: "system" | "cache"; day?: string } = {}) =>
      store.countToday({ quotaKind: o.quotaKind ?? "system", ownerId: o.ownerId, day: o.day ?? day });

    it("uses 21:00Z day boundaries ([start, end))", async () => {
      const times = [
        "2026-12-05T20:59:59.999Z",
        "2026-12-05T21:00:00.000Z",
        "2026-12-06T12:00:00.000Z",
        "2026-12-06T20:59:59.999Z",
        "2026-12-06T21:00:00.000Z",
      ];
      for (const t of times) await store.insert(mkJob({ createdAt: at(t), updatedAt: at(t) }), SYS);
      expect(await count()).toBe(3);
      expect(await count({ day: "2026-12-07" })).toBe(1);
      expect(await count({ day: "2026-12-05" })).toBe(1);
    });

    it("filters by quota kind, excludes failed, and matches null owner with null", async () => {
      await seedUser(h.db, "u1");
      const t = at("2026-12-06T10:00:00Z");
      const base = { createdAt: t, updatedAt: t };
      const a = mkJob(base);
      const b = mkJob(base);
      const c = mkJob(base);
      const d = mkJob(base);
      await store.insert(a, SYS);
      await store.insert(b, SYS);
      await store.insert(c, { quotaKind: "cache" });
      await store.insert(d, { quotaKind: "system", ownerId: "u1" });
      expect(await count()).toBe(2);
      expect(await count({ quotaKind: "cache" })).toBe(1);
      expect(await count({ ownerId: "u1" })).toBe(1);
      await store.update(a.id, { status: "failed" });
      expect(await count()).toBe(1);
    });
  });

  describe("terminal stickiness", () => {
    const withLogger = () => {
      const warns: Array<{ msg: string; fields?: LogFields }> = [];
      const logger: Logger = {
        info() {},
        error() {},
        warn: (msg, fields) => void warns.push({ msg, fields }),
        child: () => logger,
      };
      return { warns, store: new PgJobStore(h.db, logger) };
    };

    it("ignores an update after ready and logs job.persist_ignored_terminal", async () => {
      const { warns, store: s } = withLogger();
      const j = mkJob();
      await s.insert(j, SYS);
      await s.update(j.id, { status: "ready", title: "First", artifactPrefix: "jobs/a" });
      await s.update(j.id, { status: "failed", title: "Second", error: { stage: "llm", code: "X", message: "m" } });
      const got = await s.get(j.id);
      expect(got).toMatchObject({ status: "ready", title: "First", artifactPrefix: "jobs/a" });
      expect(got?.error).toBeUndefined();
      expect(warns).toEqual([
        {
          msg: "job.persist_ignored_terminal",
          fields: { jobId: j.id, rowStatus: "ready", patchStatus: "failed" },
        },
      ]);
    });

    it("ignores a late ready after failed", async () => {
      const { warns, store: s } = withLogger();
      const j = mkJob();
      await s.insert(j, SYS);
      const error = { stage: "tts" as const, code: "INTERRUPTED", message: "gone" };
      await s.update(j.id, { status: "failed", error });
      await s.update(j.id, { status: "ready", title: "Late" });
      await s.update(j.id, { cost });
      const got = await s.get(j.id);
      expect(got).toMatchObject({ status: "failed", error });
      expect(got?.title).toBeUndefined();
      expect(got?.cost).toBeUndefined();
      expect(warns.map((w) => w.msg)).toEqual(["job.persist_ignored_terminal", "job.persist_ignored_terminal"]);
      expect(warns[1]?.fields).toMatchObject({ rowStatus: "failed", patchStatus: "none" });
    });

    it("does not log for a missing id or an applied update", async () => {
      const { warns, store: s } = withLogger();
      const j = mkJob();
      await s.insert(j, SYS);
      await s.update(j.id, { status: "llm" });
      await s.update(randomUUID(), { status: "ready" });
      expect(warns).toEqual([]);
    });
  });

  describe("claimInterrupted", () => {
    const stale = () => new Date(Date.now() - 30_000);
    const seed = async (status: Parameters<PgJobStore["update"]>[1]["status"], ageMs: number): Promise<string> => {
      const at = Date.now() - ageMs;
      const j = mkJob({ createdAt: at, updatedAt: at });
      await store.insert(j, SYS);
      if (status !== "queued") await store.update(j.id, { status, updatedAt: at });
      return j.id;
    };

    it("fails a stale running row, recording the stage it died in", async () => {
      const id = await seed("tts", 60_000);
      expect(await store.claimInterrupted(id, stale())).toBe(true);
      const got = await store.get(id);
      expect(got?.status).toBe("failed");
      expect(got?.error).toEqual({
        stage: "tts",
        code: "INTERRUPTED",
        message: "The server restarted while this job was running.",
      });
      const row = (await h.db.select().from(jobs))[0];
      expect(row?.errorCode).toBe("INTERRUPTED");
      expect(row?.finishedAt).not.toBeNull();
      expect(row?.stageDetail).toBeNull();
    });

    it("takes a custom message", async () => {
      const id = await seed("llm", 60_000);
      expect(await store.claimInterrupted(id, stale(), "custom")).toBe(true);
      expect((await store.get(id))?.error).toMatchObject({ stage: "llm", message: "custom" });
    });

    it("the second claimant loses", async () => {
      const id = await seed("verifying", 60_000);
      expect(await store.claimInterrupted(id, stale())).toBe(true);
      expect(await store.claimInterrupted(id, stale())).toBe(false);
    });

    it("two concurrent claims have exactly one winner", async () => {
      const id = await seed("assembling", 60_000);
      const results = await Promise.all([store.claimInterrupted(id, stale()), store.claimInterrupted(id, stale())]);
      expect(results.filter(Boolean)).toHaveLength(1);
      expect((await store.get(id))?.error?.stage).toBe("assembling");
    });

    it("leaves fresh rows alone", async () => {
      const id = await seed("tts", 0);
      expect(await store.claimInterrupted(id, stale())).toBe(false);
      expect((await store.get(id))?.status).toBe("tts");
    });

    it("never claims queued, terminal or unknown rows", async () => {
      const queued = await seed("queued", 60_000);
      const ready = await seed("ready", 60_000);
      const failed = await seed("failed", 60_000);
      for (const id of [queued, ready, failed, randomUUID()]) {
        expect(await store.claimInterrupted(id, stale())).toBe(false);
      }
      expect((await store.get(queued))?.status).toBe("queued");
      expect((await store.get(ready))?.status).toBe("ready");
    });
  });

  describe("claimQueued", () => {
    const stale = () => new Date(Date.now() - 30_000);
    const seedQueued = async (ageMs: number): Promise<string> => {
      const at = Date.now() - ageMs;
      const j = mkJob({ createdAt: at, updatedAt: at });
      await store.insert(j, SYS);
      return j.id;
    };

    it("claims a stale queued row and touches updated_at", async () => {
      const id = await seedQueued(60_000);
      const before = (await store.get(id))!.updatedAt;
      expect(await store.claimQueued(id, stale())).toBe(true);
      const got = await store.get(id);
      expect(got?.status).toBe("queued");
      expect(got!.updatedAt).toBeGreaterThan(before);
      expect(got!.updatedAt).toBeGreaterThan(stale().getTime());
    });

    it("a repeat claim loses because the touch made the row fresh", async () => {
      const id = await seedQueued(60_000);
      expect(await store.claimQueued(id, stale())).toBe(true);
      expect(await store.claimQueued(id, stale())).toBe(false);
    });

    it("only one of two concurrent claims wins", async () => {
      const id = await seedQueued(60_000);
      const results = await Promise.all([store.claimQueued(id, stale()), store.claimQueued(id, stale())]);
      expect(results.filter(Boolean)).toHaveLength(1);
    });

    it("ignores fresh, running, terminal and unknown rows", async () => {
      const fresh = await seedQueued(0);
      const running = await seedQueued(60_000);
      await store.update(running, { status: "llm", updatedAt: Date.now() - 60_000 });
      const done = await seedQueued(60_000);
      await store.update(done, { status: "ready" });
      for (const id of [fresh, running, done, randomUUID()]) expect(await store.claimQueued(id, stale())).toBe(false);
    });
  });
});

import { eq } from "drizzle-orm";
function eqId(id: string) {
  return eq(jobs.id, id);
}
