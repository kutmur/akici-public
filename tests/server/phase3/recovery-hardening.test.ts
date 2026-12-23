import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JobRepository, Logger, SpendLedger } from "../../../src/core/ports";
import type { CreditLedger } from "../../../src/core/ports/credit-ledger";
import type { JobStore, StoredJob, StoredQuotaKind } from "../../../src/core/ports/job-store";
import { FakeClock } from "../../../src/server/adapters/clock";
import type { Container } from "../../../src/server/container";
import type { PipelineOrchestrator } from "../../../src/server/pipeline/orchestrator";
import { recoverJobs } from "../../../src/server/recovery";
import { Hold, holdLlm, INPUT, makeRig, newJobId, until, type Rig } from "./support";

const ENV = { QUOTA_DAILY: "5", SPEND_CAP_USD_DAILY: "1", JOB_COST_RESERVE_USD: "0.05" };
const STALE_MS = 1000;
const FOLLOW_UP_MS = STALE_MS + 15_000;
const TICKS = { HEARTBEAT_INTERVAL_MS: "0", RECOVERY_INTERVAL_MS: String(FOLLOW_UP_MS) };
const FAKE_INTERVALS = { toFake: ["setInterval" as const, "clearInterval" as const] };
const T0 = Date.parse("2026-12-06T10:00:00Z");

let rig: Rig;
beforeEach(async () => {
  rig = await makeRig();
});
afterEach(async () => {
  vi.useRealTimers();
  await rig.cleanup();
});

async function seed(
  c: Container,
  status: "queued" | "tts",
  at: number,
  quotaKind: StoredQuotaKind = "system",
): Promise<string> {
  const id = newJobId();
  await c.jobStore.insert({ id, input: INPUT, status: "queued", createdAt: at, updatedAt: at }, { quotaKind });
  if (status !== "queued") await c.jobStore.update(id, { status, updatedAt: at });
  if (quotaKind === "system") await c.spend.reserve(id, 0.05);
  return id;
}

const doneCount = (logs: string[]): number => logs.filter((l) => l.includes("recovery.done")).length;

describe("periodic recovery tick", () => {
  it("leaves fresh rows alone at boot and settles them on the next tick", async () => {
    const clock = new FakeClock(T0);
    const b = await rig.boot({ ...ENV, ...TICKS, RECOVERY_STALE_MS: String(STALE_MS) }, { clock });
    const id = await seed(b.c, "tts", clock.now());

    vi.useFakeTimers(FAKE_INTERVALS);
    const first = await b.c.recover();
    expect(first).toEqual({ interrupted: 0, requeued: 0, failedQueued: 0 });
    expect((await b.c.jobStore.get(id))?.status).toBe("tts");
    expect(vi.getTimerCount()).toBe(1);

    clock.advance(FOLLOW_UP_MS);
    await vi.advanceTimersByTimeAsync(FOLLOW_UP_MS);
    vi.useRealTimers();

    await until(async () => (await b.c.jobStore.get(id))?.status === "failed", "the periodic tick");
    expect((await b.c.jobStore.get(id))?.error).toMatchObject({ stage: "tts", code: "INTERRUPTED" });
    await until(async () => (await rig.reservations()) === 0, "the reservation release");
    expect(doneCount(b.logs)).toBe(2);
  });

  it("does not schedule a tick when RECOVERY_STALE_MS is 0", async () => {
    const b = await rig.boot({ ...ENV, RECOVERY_STALE_MS: "0" });
    vi.useFakeTimers(FAKE_INTERVALS);
    await b.c.recover();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("close() cancels the recovery interval", async () => {
    const clock = new FakeClock(T0);
    const b = await rig.boot({ ...ENV, ...TICKS, RECOVERY_STALE_MS: String(STALE_MS) }, { clock });
    const id = await seed(b.c, "tts", clock.now());

    vi.useFakeTimers(FAKE_INTERVALS);
    await b.c.recover();
    expect(vi.getTimerCount()).toBe(1);
    await b.c.close();
    expect(vi.getTimerCount()).toBe(0);

    clock.advance(FOLLOW_UP_MS);
    await vi.advanceTimersByTimeAsync(FOLLOW_UP_MS);
    vi.useRealTimers();
    expect(doneCount(b.logs)).toBe(1);
    expect(((await rig.db.db) && (await b.c.jobStore.get(id)))?.status).toBe("tts");
  });

  it("does not schedule a tick after close()", async () => {
    const b = await rig.boot({ ...ENV, ...TICKS, RECOVERY_STALE_MS: String(STALE_MS) });
    await b.c.close();
    vi.useFakeTimers(FAKE_INTERVALS);
    await b.c.recover();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("recover() next to a live job and concurrent callers", () => {
  it("skips a job that runs in this process even when its row is stale", async () => {
    const hold = new Hold();
    const base = await rig.boot({ ...ENV, RECOVERY_STALE_MS: "0" });
    const live = await rig.boot({ ...ENV, RECOVERY_STALE_MS: "0" }, { llmFactory: holdLlm(base.c, hold) });
    const id = (await live.post()).json.job!.id;
    await until(async () => (await live.c.jobStore.get(id))?.status === "llm", "the llm row");

    expect(await live.c.recover()).toEqual({ interrupted: 0, requeued: 0, failedQueued: 0 });
    expect((await live.c.jobStore.get(id))?.status).toBe("llm");
    expect(await rig.reservations()).toBe(1);

    hold.open();
    expect((await live.finish(id)).status).toBe("ready");
  });

  it("two concurrent recover() calls share one pass", async () => {
    const b = await rig.boot({ ...ENV, RECOVERY_STALE_MS: "0" });
    await seed(b.c, "tts", Date.now() - 60_000);
    const after = await rig.boot({ ...ENV, RECOVERY_STALE_MS: "0" });
    const [a, c] = await Promise.all([after.c.recover(), after.c.recover()]);
    expect(a).toBe(c);
    expect(a).toEqual({ interrupted: 1, requeued: 0, failedQueued: 0 });
    expect(doneCount(after.logs)).toBe(1);
  });

  it("starts a new pass once the previous one finished", async () => {
    const b = await rig.boot({ ...ENV, RECOVERY_STALE_MS: "0" });
    expect(await b.c.recover()).toEqual({ interrupted: 0, requeued: 0, failedQueued: 0 });
    await seed(b.c, "tts", Date.now() - 60_000);
    const other = await rig.boot({ ...ENV, RECOVERY_STALE_MS: "0" });
    expect((await other.c.recover()).interrupted).toBe(1);
    expect(doneCount(b.logs)).toBe(1);
  });

  it("an old instance's late ready write cannot undo the recovery failure", async () => {
    const hold = new Hold();
    const first = await rig.boot({ ...ENV, RECOVERY_STALE_MS: "0" });
    const old = await rig.boot({ ...ENV, RECOVERY_STALE_MS: "0" }, { llmFactory: holdLlm(first.c, hold) });
    const id = (await old.post()).json.job!.id;
    await until(async () => (await old.c.jobStore.get(id))?.status === "llm", "the llm row");

    const restarted = await rig.boot({ ...ENV, RECOVERY_STALE_MS: "0" });
    expect((await restarted.c.recover()).interrupted).toBe(1);
    expect((await restarted.c.jobStore.get(id))?.status).toBe("failed");

    hold.open();
    expect((await old.finish(id)).status).toBe("ready");
    await old.c.orchestrator.drain();
    await until(() => old.logs.some((l) => l.includes("job.persist_ignored_terminal")), "the ignored write");
    const row = await restarted.c.jobStore.get(id);
    expect(row?.status).toBe("failed");
    expect(row?.error).toMatchObject({ code: "INTERRUPTED" });
    expect(row?.artifactPrefix).toBeUndefined();
  });
});

describe("recoverJobs claim losers", () => {
  const silent: Logger = { info() {}, warn() {}, error() {}, child: () => silent };

  function stored(status: StoredJob["status"], quotaKind: StoredQuotaKind): StoredJob {
    return {
      id: newJobId(),
      input: INPUT,
      status,
      createdAt: 1,
      updatedAt: 1,
      quotaKind,
      ownerId: null,
      slug: "s",
      visibility: "public",
      voice: "ece",
      moderationStatus: "pending",
      deletedAt: null,
      cacheSourceJobId: null,
      hasUploads: false,
      promptVersion: "v1",
    };
  }

  function harness(jobs: StoredJob[]) {
    const calls = { release: [] as string[], refund: [] as string[], reserve: [] as string[], update: [] as string[] };
    const submit = vi.fn();
    const deps = {
      jobStore: {
        listNonTerminal: async () => jobs,
        claimInterrupted: async () => false,
        claimQueued: async () => false,
        update: async (id: string) => void calls.update.push(id),
      } as unknown as JobStore,
      repository: { get: () => undefined } as unknown as JobRepository,
      orchestrator: { submit } as unknown as PipelineOrchestrator,
      spend: {
        reserve: async (id: string) => void calls.reserve.push(id),
        release: async (id: string) => void calls.release.push(id),
      } as unknown as SpendLedger,
      ledger: { refund: async (id: string) => void calls.refund.push(id) } as unknown as CreditLedger,
      reserveUsd: 0.05,
      logger: silent,
      staleMs: 0,
    };
    return { deps, calls, submit };
  }

  it("a lost interrupted claim neither releases spend nor refunds", async () => {
    const { deps, calls, submit } = harness([stored("tts", "system"), stored("llm", "cache")]);
    expect(await recoverJobs(deps)).toEqual({ interrupted: 0, requeued: 0, failedQueued: 0 });
    expect(calls).toEqual({ release: [], refund: [], reserve: [], update: [] });
    expect(submit).not.toHaveBeenCalled();
  });

  it("a lost queued claim neither reserves, requeues, fails nor settles", async () => {
    const { deps, calls, submit } = harness([stored("queued", "system"), stored("queued", "cache")]);
    expect(await recoverJobs(deps)).toEqual({ interrupted: 0, requeued: 0, failedQueued: 0 });
    expect(calls).toEqual({ release: [], refund: [], reserve: [], update: [] });
    expect(submit).not.toHaveBeenCalled();
  });

  it("a won interrupted claim releases spend and refunds exactly once", async () => {
    const job = stored("tts", "system");
    const { deps, calls } = harness([job]);
    deps.jobStore.claimInterrupted = async () => true;
    expect(await recoverJobs(deps)).toEqual({ interrupted: 1, requeued: 0, failedQueued: 0 });
    expect(calls.release).toEqual([job.id]);
    expect(calls.refund).toEqual([job.id]);
  });

  it("a queued legacy byok row is failed and never resubmitted on system spend", async () => {
    const job = { ...stored("queued", "system"), legacyByok: true };
    const { deps, calls, submit } = harness([job]);
    deps.jobStore.claimQueued = async () => true;
    expect(await recoverJobs(deps)).toEqual({ interrupted: 0, requeued: 0, failedQueued: 1 });
    expect(calls.reserve).toEqual([]);
    expect(calls.update).toEqual([job.id]);
    expect(submit).not.toHaveBeenCalled();
  });

  it("a job already in memory is never claimed", async () => {
    const job = stored("tts", "system");
    const { deps } = harness([job]);
    const claim = vi.fn(async () => true);
    deps.jobStore.claimInterrupted = claim;
    deps.repository = { get: () => ({ ...job }) } as unknown as JobRepository;
    expect(await recoverJobs(deps)).toEqual({ interrupted: 0, requeued: 0, failedQueued: 0 });
    expect(claim).not.toHaveBeenCalled();
  });

  it("passes the stale cutoff derived from now() and staleMs to the claim", async () => {
    const { deps } = harness([stored("tts", "system")]);
    const cutoffs: number[] = [];
    deps.jobStore.claimInterrupted = async (_id, staleBefore) => {
      cutoffs.push(staleBefore.getTime());
      return false;
    };
    await recoverJobs({ ...deps, staleMs: 45_000, now: () => 1_000_000 });
    expect(cutoffs).toEqual([955_000]);
  });
});
