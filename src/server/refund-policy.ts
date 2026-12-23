import type { JobCost, Logger } from "../core/ports";
import type { CreditLedger, QuotaKind } from "../core/ports/credit-ledger";
import type { StoredJob } from "../core/ports/job-store";
import { redact } from "./redact";

export function hasProviderSpend(cost: JobCost | undefined): boolean {
  if (!cost) return false;
  return (
    cost.inputTok + cost.outputTok + cost.cachedTok + cost.thoughtTok > 0 ||
    cost.costCr - (cost.intent?.costCr ?? 0) > 1e-9 ||
    cost.ttsSeconds > 0 ||
    (cost.llmCostUsd ?? 0) > 0 ||
    (cost.ttsCostUsd ?? 0) > 0
  );
}

export const SOURCE_DELETED = "source_deleted";

export type CancelReason = "cancelled" | typeof SOURCE_DELETED;

export function keepsCreditOnFailure(job: Pick<StoredJob, "status" | "error" | "cost">): boolean {
  if (job.status !== "failed" || job.error?.code === SOURCE_DELETED) return false;
  return job.error?.code === "cancelled" && hasProviderSpend(job.cost);
}

const REFUND_ATTEMPTS = 2;
const REFUND_BACKOFF_MS = 100;

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export async function refundWithRetry(
  ledger: CreditLedger,
  jobId: string,
  logger: Logger,
  opts: { kind?: QuotaKind; ownerId?: string | null; sleep?: (ms: number) => Promise<void> } = {},
): Promise<boolean> {
  const sleep = opts.sleep ?? defaultSleep;
  let last: unknown;
  for (let attempt = 1; attempt <= REFUND_ATTEMPTS; attempt++) {
    try {
      await ledger.refund(jobId, opts.kind, opts.ownerId);
      return true;
    } catch (e) {
      last = e;
      if (attempt < REFUND_ATTEMPTS) await sleep(REFUND_BACKOFF_MS * attempt);
    }
  }
  logger.error("credit.refund_failed", {
    jobId,
    attempts: REFUND_ATTEMPTS,
    error: last instanceof Error ? redact(last.message).slice(0, 300) : "unknown",
  });
  return false;
}
