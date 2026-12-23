import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JobInput, JobRepository, JobRuntime, SpendLedger } from "../../../src/core/ports";
import type { CreditLedger } from "../../../src/core/ports/credit-ledger";
import type { JobStore, StoredJob } from "../../../src/core/ports/job-store";
import { nullLogger } from "../../../src/server/adapters/log";
import { PROMPT_VERSION } from "../../../src/core/prompt-hash";
import type { PipelineOrchestrator } from "../../../src/server/pipeline/orchestrator";
import { recoverJobs } from "../../../src/server/recovery";
import { INPUT, makeRig, newJobId, TEST_USER, type Rig } from "./support";

const stored = (over: Partial<StoredJob>): StoredJob => ({
  id: newJobId(),
  input: INPUT,
  status: "queued",
  createdAt: 1,
  updatedAt: 1,
  quotaKind: "system",
  ownerId: TEST_USER,
  slug: "AbCdEfGhIjKl",
  visibility: "public",
  voice: "ece",
  moderationStatus: "pending",
  deletedAt: null,
  cacheSourceJobId: null,
  hasUploads: false,
  promptVersion: PROMPT_VERSION,
  ...over,
});

describe("recovery resubmits with the stored runtime", () => {
  it("keeps voice, visibility, prompt version and moderation of a queued system job", async () => {
    const job = stored({ voice: "kaan", visibility: "unlisted", promptVersion: "v7", moderationStatus: "passed" });
    const submit = vi.fn((_input: JobInput, _runtime?: JobRuntime) => ({ id: job.id }));
    const jobStore = { listNonTerminal: async () => [job], claimQueued: async () => true } as unknown as JobStore;
    const summary = await recoverJobs({
      jobStore,
      repository: { get: () => undefined } as unknown as JobRepository,
      orchestrator: { submit } as unknown as PipelineOrchestrator,
      spend: { reserve: async () => {}, release: async () => {} } as unknown as SpendLedger,
      ledger: { refund: async () => 0 } as unknown as CreditLedger,
      reserveUsd: 0.05,
      logger: nullLogger,
      staleMs: 0,
    });
    expect(summary.requeued).toBe(1);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit.mock.calls[0]?.[1]).toEqual({
      quotaKind: "system",
      ownerId: TEST_USER,
      voice: "kaan",
      visibility: "unlisted",
      promptVersion: "v7",
      moderationStatus: "passed",
    });
  });

  it("an unknown stored voice falls back to the default (undefined) instead of reaching the engine", async () => {
    const job = stored({ voice: "nobody" });
    const submit = vi.fn((_input: JobInput, _runtime?: JobRuntime) => ({ id: job.id }));
    await recoverJobs({
      jobStore: { listNonTerminal: async () => [job], claimQueued: async () => true } as unknown as JobStore,
      repository: { get: () => undefined } as unknown as JobRepository,
      orchestrator: { submit } as unknown as PipelineOrchestrator,
      spend: { reserve: async () => {}, release: async () => {} } as unknown as SpendLedger,
      ledger: { refund: async () => 0 } as unknown as CreditLedger,
      reserveUsd: 0.05,
      logger: nullLogger,
      staleMs: 0,
    });
    expect(submit.mock.calls[0]?.[1]?.voice).toBeUndefined();
  });
});

describe("recovery of a queued cache job", () => {
  let rig: Rig;
  beforeEach(async () => {
    rig = await makeRig();
  });
  afterEach(() => rig.cleanup());

  it("fails with INTERRUPTED and has no spend, reservation or credit side effects", async () => {
    const base = await rig.boot({
      QUOTA_DAILY: "5",
      SPEND_CAP_USD_DAILY: "1",
      JOB_COST_RESERVE_USD: "0.05",
      RECOVERY_STALE_MS: "0",
    });
    const id = newJobId();
    await base.c.jobStore.insert(
      { id, input: INPUT, status: "queued", createdAt: Date.now(), updatedAt: Date.now() },
      { quotaKind: "cache", ownerId: TEST_USER, voice: "kaan" },
    );
    const creditsBefore = await base.c.ledger.get("system", TEST_USER);

    const after = await rig.boot({
      QUOTA_DAILY: "5",
      SPEND_CAP_USD_DAILY: "1",
      JOB_COST_RESERVE_USD: "0.05",
      RECOVERY_STALE_MS: "0",
    });
    const summary = await after.c.recover();
    expect(summary).toEqual({ interrupted: 0, requeued: 0, failedQueued: 1 });
    const row = await after.c.jobStore.get(id);
    expect(row?.status).toBe("failed");
    expect(row?.error?.code).toBe("INTERRUPTED");
    expect(after.c.repository.get(id)).toBeUndefined();
    expect(await rig.reservations()).toBe(0);
    expect(await after.c.ledger.get("system", TEST_USER)).toBe(creditsBefore);
  });
});
