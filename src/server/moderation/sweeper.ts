import type { Logger } from "../../core/ports";
import type { JobStore, StoredJob } from "../../core/ports/job-store";
import type { ArtifactVisibility } from "../publish/visibility";
import type { ContentGate } from "./gate";

const DEFAULT_INTERVAL_MS = 10 * 60 * 1000;
const DEFAULT_BATCH = 20;

export interface SweepResult {
  checked: number;
  passed: number;
  flagged: number;
  stillPending: number;
  missing: number;
  reconciled: number;
}

export interface ModerationSweeper {
  start(): void;

  stop(): Promise<void>;

  runOnce(signal?: AbortSignal): Promise<SweepResult>;
}

export interface ModerationSweeperDeps {
  store: Pick<JobStore, "listForModerationSweep" | "listForReconcile">;
  artifacts?: Pick<ArtifactVisibility, "reconcile">;
  reconcileBatch?: number;
  gate: ContentGate;
  logger: Logger;
  intervalMs?: number;
  batch?: number;
}

export function createModerationSweeper(deps: ModerationSweeperDeps): ModerationSweeper {
  const { store, gate, logger } = deps;
  const intervalMs = deps.intervalMs ?? DEFAULT_INTERVAL_MS;
  const batch = deps.batch ?? DEFAULT_BATCH;
  let inFlight: Promise<SweepResult> | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let stopped = false;
  let reconcileAfter: string | undefined;
  const reconcileBatch = deps.reconcileBatch ?? 100;
  const stopCtl = new AbortController();

  async function sweepJob(job: StoredJob, signal: AbortSignal | undefined, tally: SweepResult): Promise<void> {
    const outcome = await gate.evaluate(job, signal);
    switch (outcome) {
      case "passed":
        tally.checked++;
        tally.passed++;
        break;
      case "flagged":
      case "pii":
        tally.checked++;
        tally.flagged++;
        break;
      case "controversial":
        tally.checked++;
        tally.stillPending++;
        break;
      case "missing":
        tally.stillPending++;
        tally.missing++;
        logger.warn("moderation.sweep_missing_explainer", { jobId: job.id });
        break;
      case "unavailable":
        tally.stillPending++;
        break;
      case "skipped":
        logger.info("moderation sweep: row changed meanwhile, skipped", { jobId: job.id });
        break;
    }
  }

  async function reconcilePass(signal: AbortSignal | undefined, tally: SweepResult): Promise<void> {
    const artifacts = deps.artifacts;
    if (!artifacts) return;
    let page: StoredJob[];
    try {
      page = await store.listForReconcile({
        ...(reconcileAfter ? { after: reconcileAfter } : {}),
        limit: reconcileBatch,
      });
    } catch (err) {
      logger.error("moderation sweep: reconcile listing failed", {
        error: err instanceof Error ? err.message : String(err),
      });
      return;
    }
    for (const job of page) {
      if (signal?.aborted || stopCtl.signal.aborted) return;
      try {
        const r = await artifacts.reconcile(job.id);
        if (r !== "ok") {
          tally.reconciled++;
          logger.warn("moderation.reconciled", { jobId: job.id, action: r });
        }
      } catch (err) {
        logger.error("moderation sweep: reconcile failed", {
          jobId: job.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      reconcileAfter = job.id;
    }
    if (page.length < reconcileBatch) reconcileAfter = undefined;
  }

  async function run(signal: AbortSignal | undefined): Promise<SweepResult> {
    const tally: SweepResult = { checked: 0, passed: 0, flagged: 0, stillPending: 0, missing: 0, reconciled: 0 };
    let jobs: StoredJob[];
    try {
      jobs = await store.listForModerationSweep(batch);
    } catch (err) {
      logger.error("moderation sweep: listing failed", { error: err instanceof Error ? err.message : String(err) });
      return tally;
    }
    for (const job of jobs) {
      if (signal?.aborted || stopCtl.signal.aborted) break;
      try {
        await sweepJob(job, signal, tally);
      } catch (err) {
        tally.stillPending++;
        logger.error("moderation sweep: job failed", {
          jobId: job.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    await reconcilePass(signal, tally);
    return tally;
  }

  function runOnce(signal?: AbortSignal): Promise<SweepResult> {
    if (inFlight) return inFlight;
    const p = run(signal).finally(() => {
      if (inFlight === p) inFlight = null;
    });
    inFlight = p;
    return p;
  }

  return {
    runOnce,
    start() {
      if (timer || stopped) return;
      void runOnce();
      timer = setInterval(() => {
        void runOnce();
      }, intervalMs);
      timer.unref();
    },
    async stop() {
      stopped = true;
      stopCtl.abort();
      if (timer) clearInterval(timer);
      timer = null;
      if (inFlight) await inFlight.catch(() => undefined);
    },
  };
}
