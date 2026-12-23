import type { JobRepository, JobStatus, Logger } from "../../core/ports";
import type { AuditEntryInput } from "../../core/ports/audit";
import type { JobStore, StoredJob } from "../../core/ports/job-store";
import type { ReportStore } from "../../core/ports/reports";
import type { StoragePort } from "../../core/ports/storage";
import { publicPrefixOf, type ArtifactVisibility } from "../publish/visibility";
import { SOURCE_DELETED, type CancelReason } from "../refund-policy";

export type DeleteActor = { kind: "owner"; userId: string } | { kind: "admin"; userId: string };

export interface DeleteOutcome {
  deleted: boolean;
  alreadyDeleted: boolean;
  copiesDeleted: number;
  reportsClosed: number;
  purgeFailed: boolean;
}

export interface JobDeleterDeps {
  repository: Pick<JobRepository, "get" | "subscribe">;
  cancel(id: string, reason?: CancelReason): boolean;
  ownerOf?: (id: string) => Promise<string | null | undefined>;
  jobStore: Pick<
    JobStore,
    "softDelete" | "softDeleteAny" | "softDeleteCopies" | "listCopyIds" | "unlistCopies" | "markStoragePurged"
  >;
  artifacts: Pick<ArtifactVisibility, "withdraw">;
  storage: Pick<StoragePort, "deletePrefix">;
  reports: Pick<ReportStore, "resolve">;
  logger: Logger;
  settleMs?: number;
  deferredPurgeMaxMs?: number;
}

export interface JobDeleter {
  remove(job: StoredJob, actor: DeleteActor): Promise<DeleteOutcome>;
}

const DEFAULT_SETTLE_MS = 10_000;
const DEFAULT_DEFERRED_PURGE_MAX_MS = 15 * 60_000;

const isTerminal = (s: JobStatus): boolean => s === "ready" || s === "failed";

const errName = (e: unknown): string => (e instanceof Error ? e.name : "unknown");

interface Gate {
  promise: Promise<boolean>;
  open(ok: boolean): void;
}

function createGate(): Gate {
  let open: (ok: boolean) => void = () => undefined;
  const promise = new Promise<boolean>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

export function createJobDeleter(deps: JobDeleterDeps): JobDeleter {
  const { repository, jobStore, storage, logger } = deps;
  const settleMs = deps.settleMs ?? DEFAULT_SETTLE_MS;
  const deferredPurgeMaxMs = deps.deferredPurgeMaxMs ?? DEFAULT_DEFERRED_PURGE_MAX_MS;

  async function purgeFiles(id: string): Promise<boolean> {
    let ok = true;
    for (const visibility of ["public", "private"] as const) {
      await storage.deletePrefix(publicPrefixOf(id), visibility).catch((e: unknown) => {
        ok = false;
        logger.warn("job.delete_files_failed", { id, visibility, error: errName(e) });
      });
    }
    return ok;
  }

  async function markPurged(id: string): Promise<void> {
    try {
      await jobStore.markStoragePurged(id);
    } catch (e) {
      logger.warn("job.mark_purged_failed", { id, error: errName(e) });
    }
  }

  async function purgeAndMark(id: string): Promise<boolean> {
    const ok = await purgeFiles(id);
    if (ok) await markPurged(id);
    return ok;
  }

  function purgeLater(id: string, committed: Promise<boolean>): void {
    void committed.then(async (ok) => {
      if (ok) await purgeAndMark(id);
    });
  }

  async function cancelReasonOf(id: string, actor: DeleteActor): Promise<CancelReason> {
    const live = repository.get(id);
    if (!live || isTerminal(live.status) || !deps.ownerOf) return "cancelled";
    try {
      const owner = await deps.ownerOf(id);
      return owner !== undefined && owner !== actor.userId ? SOURCE_DELETED : "cancelled";
    } catch (e) {
      logger.warn("job.delete_owner_lookup_failed", { id, error: errName(e) });
      return SOURCE_DELETED;
    }
  }

  function settle(id: string, committed: Promise<boolean>, reason: CancelReason = "cancelled"): Promise<boolean> {
    const live = repository.get(id);
    if (!live || isTerminal(live.status)) return Promise.resolve(true);
    deps.cancel(id, reason);
    return new Promise((resolve) => {
      let state: "waiting" | "deferred" | "done" = "waiting";
      let off: (() => void) | undefined;
      const release = (): void => {
        const fn = off;
        off = undefined;
        fn?.();
      };
      const onTerminal = (): void => {
        if (state === "done") return;
        const deferred = state === "deferred";
        state = "done";
        clearTimeout(timer);
        clearTimeout(cap);
        release();
        if (deferred) purgeLater(id, committed);
        else resolve(true);
      };
      const gone = (): boolean => {
        const now = repository.get(id);
        return !now || isTerminal(now.status);
      };
      let cap: ReturnType<typeof setTimeout> | undefined;
      const timer = setTimeout(() => {
        if (state !== "waiting") return;
        state = "deferred";
        resolve(false);
        if (gone()) {
          onTerminal();
          return;
        }
        cap = setTimeout(() => {
          if (state !== "deferred") return;
          state = "done";
          release();
          logger.warn("job.delete_purge_deferred_expired", { id });
        }, deferredPurgeMaxMs);
        cap.unref?.();
      }, settleMs);
      off = repository.subscribe(id, (j) => {
        if (isTerminal(j.status)) onTerminal();
      });
      if (gone()) onTerminal();
    });
  }

  async function settleAll(ids: readonly string[], committed: Promise<boolean>, actor: DeleteActor): Promise<string[]> {
    const settled = await Promise.all(
      ids.map(async (target) => settle(target, committed, await cancelReasonOf(target, actor))),
    );
    return ids.filter((_, i) => !settled[i]);
  }

  async function copyIdsOf(id: string): Promise<string[]> {
    try {
      return await jobStore.listCopyIds(id);
    } catch (e) {
      logger.warn("job.list_copies_failed", { id, error: errName(e) });
      return [];
    }
  }

  async function deleteCopies(id: string): Promise<number> {
    try {
      return (await jobStore.softDeleteCopies(id)).length;
    } catch (e) {
      logger.warn("job.delete_copies_failed", { id, error: errName(e) });
      return 0;
    }
  }

  async function purgeAll(ids: readonly string[], pending: ReadonlySet<string>): Promise<boolean> {
    let ok = true;
    for (const target of ids) {
      const purged = pending.has(target) ? await purgeFiles(target) : await purgeAndMark(target);
      if (!purged) ok = false;
    }
    return ok;
  }

  function auditEntry(job: StoredJob, actor: DeleteActor): AuditEntryInput {
    return {
      actorId: actor.userId,
      action: actor.kind === "admin" ? "job.delete" : "job.delete.owner",
      targetType: "job",
      targetId: job.id,
      meta: { slug: job.slug, ownerId: job.ownerId },
    };
  }

  async function closeReports(ids: readonly string[], actor: DeleteActor): Promise<number> {
    if (actor.kind !== "admin") return 0;
    let closed = 0;
    for (const target of ids) {
      try {
        closed += await deps.reports.resolve({ jobId: target }, "resolved", actor.userId);
      } catch (e) {
        logger.warn("job.delete_reports_failed", { id: target, error: errName(e) });
      }
    }
    return closed;
  }

  async function run(job: StoredJob, actor: DeleteActor, gate: Gate): Promise<DeleteOutcome> {
    const id = job.id;
    const alreadyDeleted = job.deletedAt !== null;
    const pending = new Set<string>();
    if (!(await settle(id, gate.promise))) pending.add(id);

    if (!alreadyDeleted) {
      const opts = { audit: auditEntry(job, actor) };
      const marked =
        actor.kind === "admin"
          ? await jobStore.softDeleteAny(id, opts)
          : await jobStore.softDelete(id, actor.userId, opts);
      if (!marked && actor.kind === "owner") {
        gate.open(false);
        return { deleted: false, alreadyDeleted: false, copiesDeleted: 0, reportsClosed: 0, purgeFailed: false };
      }
    }
    gate.open(true);

    const copyIds = await copyIdsOf(id);
    for (const target of await settleAll(copyIds, gate.promise, actor)) pending.add(target);
    let copiesDeleted = await deleteCopies(id);

    if (!alreadyDeleted) {
      await deps.artifacts.withdraw(id, { copies: true }).catch((e: unknown) => {
        logger.warn("job.withdraw_copies_failed", { id, error: errName(e) });
      });
      await jobStore.unlistCopies(id).catch((e: unknown) => {
        logger.warn("job.unlist_copies_failed", { id, error: errName(e) });
      });
    }

    let purged = await purgeAll([id, ...copyIds], pending);

    const known = new Set(copyIds);
    const late = (await copyIdsOf(id)).filter((target) => !known.has(target));
    if (late.length > 0) {
      for (const target of await settleAll(late, gate.promise, actor)) pending.add(target);
      copiesDeleted += await deleteCopies(id);
      if (!(await purgeAll(late, pending))) purged = false;
    }

    const reportsClosed = await closeReports([id, ...copyIds, ...late], actor);
    return { deleted: true, alreadyDeleted, copiesDeleted, reportsClosed, purgeFailed: !purged };
  }

  async function remove(job: StoredJob, actor: DeleteActor): Promise<DeleteOutcome> {
    const gate = createGate();
    try {
      return await run(job, actor, gate);
    } finally {
      gate.open(false);
    }
  }

  return { remove };
}
