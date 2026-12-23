import { CapacityExhaustedError, ConfigError } from "../core/errors";
import type { JobRepository, JobRuntime, Logger, SpendLedger, StageName } from "../core/ports";
import { modeOfVersion } from "../core/model-key";
import { isVoiceId } from "../shared/voices";
import type { CreditLedger } from "../core/ports/credit-ledger";
import type { JobStore, StoredJob } from "../core/ports/job-store";
import { loadRecoveryStaleMs } from "./config";
import { keepsCreditOnFailure, refundWithRetry } from "./refund-policy";
import { redact } from "./redact";
import { QueueClosedError, QueueFullError } from "./pipeline/errors";
import type { PipelineOrchestrator } from "./pipeline/orchestrator";

export interface RecoverySummary {
  interrupted: number;

  requeued: number;

  failedQueued: number;
}

export interface RecoveryDeps {
  jobStore: JobStore;
  repository: JobRepository;
  orchestrator: PipelineOrchestrator;
  spend: SpendLedger;
  ledger: CreditLedger;
  reserveUsd: number;
  fallbackAvailable?: boolean;
  needsGemini?: (requestedModel: string | undefined) => boolean;
  isGeminiModel?: (requestedModel: string | undefined) => boolean;
  logger: Logger;

  staleMs: number;
  now?: () => number;
}

export interface LivenessConfig {
  heartbeatIntervalMs: number;
  recoveryIntervalMs: number;
  staleMs: number;
}

const DEFAULT_HEARTBEAT_INTERVAL_MS = 10_000;
const DEFAULT_RECOVERY_INTERVAL_MS = 60_000;
const STALE_MARGIN_MS = 15_000;

function intEnv(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) throw new Error(`${name} must be a non-negative integer (got "${raw}")`);
  return n;
}

export function loadLivenessConfig(env: NodeJS.ProcessEnv = process.env): LivenessConfig {
  const heartbeatIntervalMs = intEnv(env, "HEARTBEAT_INTERVAL_MS", DEFAULT_HEARTBEAT_INTERVAL_MS);
  const recoveryIntervalMs = intEnv(env, "RECOVERY_INTERVAL_MS", DEFAULT_RECOVERY_INTERVAL_MS);
  const staleExplicit = Boolean(env.RECOVERY_STALE_MS?.trim());
  if (heartbeatIntervalMs === 0 && recoveryIntervalMs > 0 && !staleExplicit) {
    throw new ConfigError(
      "HEARTBEAT_INTERVAL_MS=0 while RECOVERY_INTERVAL_MS is above 0 requires an explicit RECOVERY_STALE_MS, otherwise running jobs would be claimed as stale.",
    );
  }
  const staleMs = staleExplicit ? loadRecoveryStaleMs(env) : 3 * heartbeatIntervalMs + STALE_MARGIN_MS;
  if (heartbeatIntervalMs > 0 && staleMs > 0 && staleMs < 2 * heartbeatIntervalMs) {
    throw new ConfigError(
      `RECOVERY_STALE_MS (${staleMs}) must be at least twice HEARTBEAT_INTERVAL_MS (${heartbeatIntervalMs}).`,
    );
  }
  return { heartbeatIntervalMs, recoveryIntervalMs, staleMs };
}

const RESTART_MESSAGE = "The server restarted before this job started.";
const GEMINI_CAPPED_MESSAGE = "Today's Gemini capacity is used up; the credit was refunded.";

const STAGES: readonly string[] = ["llm", "validating", "tts", "assembling", "verifying"];

function runtimeOf(job: StoredJob, quotaKind: "system"): JobRuntime {
  const mode = modeOfVersion(job.promptVersion);
  return {
    ...(mode ? { intent: { mode, prob: 0, model: "recovered", ms: 0, costCr: 0 } } : {}),
    quotaKind,
    ownerId: job.ownerId,
    voice: isVoiceId(job.voice) ? job.voice : undefined,
    visibility: job.visibility,
    promptVersion: job.promptVersion,
    requestedModel: job.requestedModel,
    moderationStatus: job.moderationStatus,
  };
}

export async function recoverJobs(deps: RecoveryDeps): Promise<RecoverySummary> {
  const { jobStore, repository, orchestrator, spend, ledger, logger } = deps;
  const summary: RecoverySummary = { interrupted: 0, requeued: 0, failedQueued: 0 };
  const staleBefore = new Date((deps.now?.() ?? Date.now()) - deps.staleMs);
  const jobs = await jobStore.listNonTerminal();

  const settle = async (job: StoredJob): Promise<void> => {
    await spend
      .release(job.id)
      .catch((e: unknown) => logger.warn("spend.release_failed", { jobId: job.id, error: describe(e) }));
    await refundWithRetry(ledger, job.id, logger, {
      kind: job.quotaKind === "cache" ? undefined : job.quotaKind,
    });
  };

  const failQueued = async (job: StoredJob, message: string, code = "INTERRUPTED"): Promise<void> => {
    const stage: StageName = STAGES.includes(job.status) ? (job.status as StageName) : "llm";
    try {
      await jobStore.update(job.id, {
        status: "failed",
        progress: undefined,
        error: { stage, code, message },
      });
    } catch (e) {
      logger.warn("recovery.fail_write_failed", { jobId: job.id, error: describe(e) });
    }
    await settle(job);
    summary.failedQueued++;
  };

  for (const job of jobs) {
    if (repository.get(job.id)) continue;
    try {
      if (job.status !== "queued") {
        if (!(await jobStore.claimInterrupted(job.id, staleBefore))) continue;
        await settle(job);
        summary.interrupted++;
        continue;
      }
      if (!(await jobStore.claimQueued(job.id, staleBefore))) continue;
      if (job.quotaKind !== "system" || job.legacyByok) {
        await failQueued(job, RESTART_MESSAGE);
        continue;
      }
      const runtime = runtimeOf(job, "system");
      try {
        if (deps.needsGemini?.(runtime.requestedModel) ?? true) await spend.reserve(job.id, deps.reserveUsd);
      } catch (e) {
        logger.warn("recovery.reserve_failed", { jobId: job.id, error: describe(e) });
        if (!(e instanceof CapacityExhaustedError) || !deps.fallbackAvailable) {
          await failQueued(job, RESTART_MESSAGE);
          continue;
        }
        if (deps.isGeminiModel?.(runtime.requestedModel) ?? false) {
          await failQueued(job, GEMINI_CAPPED_MESSAGE, "GEMINI_CAPACITY_REACHED");
          continue;
        }
        runtime.geminiCapped = true;
      }
      try {
        orchestrator.submit(job.input, runtime, { id: job.id });
        summary.requeued++;
      } catch (e) {
        if (e instanceof QueueClosedError) {
          await spend.release(job.id).catch(() => undefined);
          continue;
        }
        if (e instanceof QueueFullError) logger.warn("recovery.queue_full", { jobId: job.id });
        else logger.warn("recovery.requeue_failed", { jobId: job.id, error: describe(e) });
        await failQueued(job, RESTART_MESSAGE);
      }
    } catch (e) {
      logger.warn("recovery.job_failed", { jobId: job.id, error: describe(e) });
    }
  }
  try {
    const ids = (await ledger.failedDebitJobIds?.()) ?? [];
    for (const id of ids) {
      const stored = await jobStore.get(id);
      if (!stored || stored.status !== "failed" || keepsCreditOnFailure(stored)) continue;
      if (stored.updatedAt > staleBefore.getTime()) continue;
      if (await refundWithRetry(ledger, id, logger)) logger.info("credit.refund_reconciled", { jobId: id });
    }
  } catch (e) {
    logger.error("recovery.reconcile_failed", { error: describe(e) });
  }
  logger.info("recovery.done", { ...summary });
  return summary;
}

function describe(e: unknown): string {
  return e instanceof Error ? redact(e.message).slice(0, 300) : "unknown";
}
