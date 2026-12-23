import { Hono, type MiddlewareHandler } from "hono";
import type { Logger } from "../../../core/ports";
import type { AuditEntryInput, AuditLog } from "../../../core/ports/audit";
import { CreditOverflowError, InvalidCursorError, type CreditAdmin } from "../../../core/ports/credit-admin";
import type { JobStore, StoredJob } from "../../../core/ports/job-store";
import type { ReportStore } from "../../../core/ports/reports";
import type { UserStore } from "../../../core/ports/users";
import { isSlug } from "../../../core/ports/job-store";
import type {
  AdminAuditResponse,
  AdminEvrenQuotaResponse,
  AdminReportItem,
  AdminReportsResponse,
  AdminUsersResponse,
  GrantCreditsResponse,
} from "../../../shared/contracts";
import { RateLimitedError } from "../../../core/errors";
import { createMemoryRateLimiter } from "../../abuse/rate-limit";
import { systemClock } from "../../adapters/clock";
import type { AppEnv } from "../env";
import { HttpError, emptyResponse, errorResponse, jsonResponse } from "../util";
import { readJsonObject } from "./account";
import type { ArtifactVisibility } from "../../publish/visibility";
import { EvrenQuotaUnavailableError, unconfiguredQuotaReader, type EvrenQuotaReader } from "../../adapters/evren/quota";
import type { DeleteActor, DeleteOutcome } from "../../jobs/delete";
import { isJobId } from "../../jobs/repository";

export interface AdminRoutesDeps {
  users: UserStore;
  jobStore: Pick<
    JobStore,
    | "get"
    | "getBySlug"
    | "setVisibility"
    | "setModeration"
    | "unlistCopies"
    | "listPublicIdsByOwner"
    | "markAdminReviewed"
  >;
  reports: Pick<ReportStore, "listOpen" | "resolve">;
  artifacts: Pick<ArtifactVisibility, "exposeIfPublic" | "withdraw">;
  audit: AuditLog;
  credits: CreditAdmin;
  deleteJob(job: StoredJob, actor: DeleteActor): Promise<DeleteOutcome>;
  requireAdmin: MiddlewareHandler<AppEnv>;
  logger: Logger;
  evrenQuota?: EvrenQuotaReader;
}

const REPORTS_PAGE = 50;
const MAX_CURSOR = 200;
const AUDIT_PAGE = 50;
const USERS_PAGE = 20;
const MAX_QUERY = 200;
const MAX_GRANT = 1000;
const GRANTS_PER_MINUTE = 30;
const DELETES_PER_MINUTE = 30;

export function createAdminRoutes(deps: AdminRoutesDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const { users, logger } = deps;

  app.use("/api/admin/*", deps.requireAdmin);

  const grantLimiter = createMemoryRateLimiter({ limit: GRANTS_PER_MINUTE, windowMs: 60_000, clock: systemClock });
  const deleteLimiter = createMemoryRateLimiter({ limit: DELETES_PER_MINUTE, windowMs: 60_000, clock: systemClock });

  app.get("/api/admin/users", async (c) => {
    const q = c.req.query("q") ?? "";
    const cursor = c.req.query("cursor");
    if (q.length > MAX_QUERY || (cursor !== undefined && cursor.length > MAX_CURSOR)) {
      throw new HttpError(400, "INVALID_INPUT", "Invalid query.");
    }
    const page = await deps.credits
      .searchUsers(q, { limit: USERS_PAGE, cursor: cursor || undefined })
      .catch((e: unknown) => {
        if (e instanceof InvalidCursorError) throw new HttpError(400, "INVALID_INPUT", e.message);
        throw e;
      });
    const body: AdminUsersResponse = { items: page.items, nextCursor: page.nextCursor };
    return jsonResponse(200, body);
  });

  app.post("/api/admin/users/:id/credits", async (c) => {
    const id = c.req.param("id");
    if (id === "" || id.length > 128) return errorResponse(400, "INVALID_INPUT", "Invalid user id.");
    const actorId = c.var.user?.id ?? "unknown";
    const hit = grantLimiter.hit(actorId);
    if (!hit.allowed) throw new RateLimitedError(hit.retryAfterSec);
    const body = await readJsonObject(c.req.raw);
    const add = body.add;
    if (typeof add !== "number" || !Number.isInteger(add) || add < 1 || add > MAX_GRANT) {
      throw new HttpError(400, "INVALID_INPUT", `add must be an integer from 1 to ${MAX_GRANT}.`);
    }
    const result = await deps.credits.grant(id, add, actorId).catch((e: unknown) => {
      if (e instanceof CreditOverflowError) throw new HttpError(400, "INVALID_INPUT", e.message);
      throw e;
    });
    if (!result) throw new HttpError(404, "NOT_FOUND", "User not found.");
    logger.info("admin.credits_granted", { by: actorId, target: id, add, before: result.before, after: result.after });
    const out: GrantCreditsResponse = result;
    return jsonResponse(200, out);
  });

  async function audit(entry: Omit<AuditEntryInput, "actorId"> & { actorId: string | undefined }): Promise<void> {
    try {
      await deps.audit.record({ ...entry, actorId: entry.actorId ?? "unknown" });
    } catch (e) {
      logger.error("admin.audit_write_failed", {
        action: entry.action,
        targetType: entry.targetType,
        targetId: entry.targetId,
        error: e instanceof Error ? e.name : "unknown",
      });
    }
  }

  app.get("/api/admin/evren-quota", async () => {
    const reader = deps.evrenQuota ?? unconfiguredQuotaReader;
    if (!reader.configured) {
      const body: AdminEvrenQuotaResponse = { configured: false, quota: null };
      return jsonResponse(200, body);
    }
    try {
      const body: AdminEvrenQuotaResponse = { configured: true, quota: await reader.read() };
      return jsonResponse(200, body);
    } catch (e) {
      if (e instanceof EvrenQuotaUnavailableError) {
        throw new HttpError(503, "PROVIDER_UNAVAILABLE", "The EVREN quota could not be read.");
      }
      throw e;
    }
  });

  app.get("/api/admin/audit", async (c) => {
    const cursor = c.req.query("cursor");
    if (cursor !== undefined && cursor.length > MAX_CURSOR) {
      throw new HttpError(400, "INVALID_INPUT", "Invalid cursor.");
    }
    const page = await deps.audit.list({ limit: AUDIT_PAGE, cursor: cursor || undefined });
    const body: AdminAuditResponse = { items: page.items, nextCursor: page.nextCursor };
    return jsonResponse(200, body);
  });

  interface WithdrawResult {
    withdrawn: number;
    failed: number;
    listFailed: boolean;
  }

  async function withdrawOwnerItems(ownerId: string, skip?: string): Promise<WithdrawResult> {
    let ids: string[];
    try {
      ids = await deps.jobStore.listPublicIdsByOwner(ownerId);
    } catch (e) {
      logger.error("admin.withdraw_list_failed", { owner: ownerId, error: e instanceof Error ? e.name : "unknown" });
      return { withdrawn: 0, failed: 0, listFailed: true };
    }
    let done = 0;
    let failed = 0;
    for (const jobId of ids) {
      if (jobId === skip) continue;
      try {
        await deps.jobStore.setVisibility(jobId, "unlisted");
        await deps.artifacts.withdraw(jobId, { copies: true });
        await deps.jobStore.unlistCopies(jobId);
        done += 1;
      } catch (e) {
        failed += 1;
        logger.error("admin.withdraw_failed", {
          owner: ownerId,
          jobId,
          error: e instanceof Error ? e.name : "unknown",
        });
      }
    }
    return { withdrawn: done, failed, listFailed: false };
  }

  async function setBanned(id: string, banned: boolean, by: string | undefined): Promise<Response> {
    if (id === "" || id.length > 128) return errorResponse(400, "INVALID_INPUT", "Invalid user id.");
    if (id === by) return errorResponse(400, "INVALID_INPUT", "You cannot change your own ban status.");
    await users.setBannedAudited(id, banned, {
      actorId: by ?? "unknown",
      action: banned ? "user.ban" : "user.unban",
      targetType: "user",
      targetId: id,
    });
    logger.info(banned ? "admin.user_banned" : "admin.user_unbanned", { by, target: id });
    if (banned) {
      const result = await withdrawOwnerItems(id);
      logger.info("admin.user_items_withdrawn", { by, target: id, items: result.withdrawn, failed: result.failed });
      return jsonResponse(200, { banned: true, ...result });
    }
    return emptyResponse(204);
  }

  app.post("/api/admin/users/:id/ban", (c) => setBanned(c.req.param("id"), true, c.var.user?.id));
  app.post("/api/admin/users/:id/unban", (c) => setBanned(c.req.param("id"), false, c.var.user?.id));

  app.get("/api/admin/reports", async (c) => {
    const cursor = c.req.query("cursor");
    if (cursor !== undefined && cursor.length > MAX_CURSOR) {
      throw new HttpError(400, "INVALID_INPUT", "Invalid cursor.");
    }
    const page = await deps.reports.listOpen({ limit: REPORTS_PAGE, cursor: cursor || undefined });
    const body: AdminReportsResponse = {
      items: page.items.map((g): AdminReportItem => ({
        jobSlug: g.slug,
        jobTitle: g.title,
        reportCount: g.reportCount,
        reasons: g.reasons,
        latestAt: g.latestAt,
        visibility: g.visibility,
        moderationStatus: g.moderationStatus,
        ownerId: g.ownerId,
      })),
      nextCursor: page.nextCursor,
    };
    return jsonResponse(200, body);
  });

  async function jobOf(slug: string): Promise<StoredJob> {
    const job = isSlug(slug) ? await deps.jobStore.getBySlug(slug) : null;
    if (!job || job.deletedAt !== null) throw new HttpError(404, "NOT_FOUND", "Explainer not found.");
    return job;
  }

  async function hide(job: StoredJob, by: string | undefined): Promise<void> {
    await deps.jobStore.setVisibility(job.id, "unlisted");
    await deps.artifacts.withdraw(job.id, { copies: true });

    const copies = await deps.jobStore.unlistCopies(job.id);
    const closed = await deps.reports.resolve({ jobId: job.id }, "resolved", by ?? "admin");
    logger.info("admin.job_hidden", { by, slug: job.slug, reportsClosed: closed, copiesUnlisted: copies });
    await audit({
      actorId: by,
      action: "job.hide",
      targetType: "job",
      targetId: job.slug,
      meta: { reportsClosed: closed, copiesUnlisted: copies },
    });
  }

  app.post("/api/admin/jobs/:slug/hide", async (c) => {
    await hide(await jobOf(c.req.param("slug")), c.var.user?.id);
    return emptyResponse(204);
  });

  app.post("/api/admin/jobs/:slug/restore", async (c) => {
    const job = await jobOf(c.req.param("slug"));
    const by = c.var.user?.id;
    if (job.hasUploads) {
      throw new HttpError(409, "JOB_PRIVATE", "This explainer uses uploads and can never be made public.");
    }

    const reviewedAt = new Date();
    await deps.jobStore.markAdminReviewed(job.id, reviewedAt);
    const closed = await deps.reports.resolve({ jobId: job.id }, "dismissed", by ?? "admin");
    if (!(await deps.jobStore.setVisibility(job.id, "public"))) {
      throw new HttpError(409, "JOB_PRIVATE", "This explainer uses uploads and can never be made public.");
    }
    await deps.jobStore.setModeration(job.id, "passed", reviewedAt);
    await deps.artifacts.exposeIfPublic(job.id);
    logger.info("admin.job_restored", { by, slug: job.slug, reportsClosed: closed });
    await audit({
      actorId: by,
      action: "job.restore",
      targetType: "job",
      targetId: job.slug,
      meta: { reportsClosed: closed },
    });
    return emptyResponse(204);
  });

  app.delete("/api/admin/jobs/:id", async (c) => {
    const ref = c.req.param("id");
    const actorId = c.var.user?.id;
    if (!actorId) throw new Error("admin delete reached without an authenticated admin");
    const hit = deleteLimiter.hit(actorId);
    if (!hit.allowed) throw new RateLimitedError(hit.retryAfterSec);
    const job = isSlug(ref) ? await deps.jobStore.getBySlug(ref) : isJobId(ref) ? await deps.jobStore.get(ref) : null;
    if (!job) throw new HttpError(404, "NOT_FOUND", "Explainer not found.");
    const outcome = await deps.deleteJob(job, { kind: "admin", userId: actorId });
    logger.info("admin.job_deleted", {
      by: actorId,
      id: job.id,
      owner: job.ownerId ?? undefined,
      alreadyDeleted: outcome.alreadyDeleted,
      copiesDeleted: outcome.copiesDeleted,
      reportsClosed: outcome.reportsClosed,
    });
    if (outcome.purgeFailed) logger.error("job.delete_purge_failed", { id: job.id });
    return emptyResponse(204);
  });

  app.post("/api/admin/jobs/:slug/ban-owner", async (c) => {
    const job = await jobOf(c.req.param("slug"));
    const by = c.var.user?.id;
    if (!job.ownerId) throw new HttpError(400, "INVALID_INPUT", "This explainer has no owner.");
    if (job.ownerId === by) throw new HttpError(400, "INVALID_INPUT", "You cannot ban yourself.");
    await users.setBannedAudited(job.ownerId, true, {
      actorId: by ?? "unknown",
      action: "user.ban",
      targetType: "user",
      targetId: job.ownerId,
      meta: { via: "report", slug: job.slug },
    });
    logger.info("admin.user_banned", { by, target: job.ownerId, via: "report" });
    const result = await withdrawOwnerItems(job.ownerId, job.id);
    await hide(job, by);
    return jsonResponse(200, { banned: true, ...result });
  });

  return app;
}
