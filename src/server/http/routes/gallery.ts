import { Hono, type Context, type MiddlewareHandler } from "hono";
import type { Logger } from "../../../core/ports";
import type { RateLimiter } from "../../../core/ports/abuse";
import { cleanSearchText, isSlug, type JobStore, type StoredJob } from "../../../core/ports/job-store";
import type { ReportReason, ReportStore } from "../../../core/ports/reports";
import type { StoragePort } from "../../../core/ports/storage";
import { RateLimitedError } from "../../../core/errors";
import type {
  ExplainerResponse,
  GalleryItem,
  GalleryResponse,
  GalleryVoice,
  MineResponse,
} from "../../../shared/contracts";
import { DEFAULT_VOICE, isVoiceId } from "../../../shared/voices";
import type { AppEnv } from "../env";
import { HttpError, emptyResponse, jsonResponse } from "../util";
import { readJsonObject } from "./account";
import { isPublicItem } from "../og";
import type { UserRecord } from "../../../core/ports/users";
import type { AuditLog } from "../../../core/ports/audit";
import type { ArtifactFile, ArtifactVisibility } from "../../publish/visibility";

export interface GalleryRoutesDeps {
  jobStore: Pick<JobStore, "getBySlug" | "listPublic" | "listMine" | "setVisibility" | "unlistCopies">;
  reports: Pick<ReportStore, "create" | "listEligibleOpenReporters" | "privacyFlagged">;
  storage: Pick<StoragePort, "publicUrl">;
  artifacts: Pick<ArtifactVisibility, "read" | "withdraw" | "hasPublicCopy">;
  assertEligible: (user: UserRecord) => void;
  verifyHuman: (cx: Context<AppEnv>, user: UserRecord) => Promise<void>;
  audit: Pick<AuditLog, "record">;

  reportLimiter: RateLimiter;
  requireUser: MiddlewareHandler<AppEnv>;

  ipLimit: MiddlewareHandler<AppEnv>;
  logger: Logger;
}

export const GALLERY_PAGE = 24;

export const REPORT_UNLIST_THRESHOLD = 3;
export const REPORTER_MIN_ACCOUNT_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_DETAIL = 1000;
const MAX_QUERY = 100;
const MAX_CURSOR = 200;
const REASONS: readonly ReportReason[] = ["spam", "wrong", "offensive", "privacy", "other"];
function toVoice(v: string): GalleryVoice {
  return isVoiceId(v) ? v : DEFAULT_VOICE;
}

const iso = (ms: number): string => new Date(ms).toISOString();
const notFound = (): HttpError => new HttpError(404, "NOT_FOUND", "Explainer not found.");

function cursorOf(raw: string | undefined): string | undefined {
  if (raw === undefined || raw === "") return undefined;
  if (raw.length > MAX_CURSOR) throw new HttpError(400, "INVALID_INPUT", "Invalid cursor.");
  return raw;
}

export function createGalleryRoutes(deps: GalleryRoutesDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const { logger } = deps;

  async function liveBySlug(slug: string): Promise<StoredJob> {
    const job = isSlug(slug) ? await deps.jobStore.getBySlug(slug) : null;
    if (!job || job.deletedAt !== null) throw notFound();
    return job;
  }

  function assertViewable(job: StoredJob, viewer: Pick<UserRecord, "id" | "role"> | undefined): void {
    if (isPublicItem(job)) return;
    if (viewer !== undefined && job.status === "ready" && (job.ownerId === viewer.id || viewer.role === "admin"))
      return;
    throw notFound();
  }

  app.get("/api/gallery", deps.ipLimit, async (c) => {
    const rawQ = c.req.query("q");
    const q = rawQ === undefined ? "" : cleanSearchText(rawQ, MAX_QUERY);
    const page = await deps.jobStore.listPublic({
      cursor: cursorOf(c.req.query("cursor")),
      q: q ? q : undefined,
      limit: GALLERY_PAGE,
    });
    const items: GalleryItem[] = page.items.map((j) => ({
      slug: j.slug,
      title: j.title ?? "",
      durationS: j.durationS ?? null,
      voice: toVoice(j.voice),
      createdAt: iso(j.createdAt),
    }));
    const body: GalleryResponse = { items, nextCursor: page.nextCursor };
    return jsonResponse(200, body);
  });

  app.get("/api/a/:slug", deps.ipLimit, async (c) => {
    const job = await liveBySlug(c.req.param("slug"));
    const viewer = c.var.user;
    assertViewable(job, viewer);
    if (!job.artifactPrefix) throw notFound();
    const open = isPublicItem(job) && (await deps.artifacts.hasPublicCopy(job.artifactPrefix));
    const base = `/api/a/${encodeURIComponent(job.slug)}`;
    const body: ExplainerResponse = {
      slug: job.slug,
      title: job.title ?? "",
      durationS: job.durationS ?? null,
      voice: toVoice(job.voice),
      createdAt: iso(job.createdAt),
      visibility: job.visibility,
      isOwner: viewer !== undefined && job.ownerId === viewer.id,
      explainerUrl: open ? deps.storage.publicUrl(`${job.artifactPrefix}/explainer.xml`) : `${base}/explainer.xml`,
      manifestUrl: open
        ? deps.storage.publicUrl(`${job.artifactPrefix}/voice-manifest.json`)
        : `${base}/voice-manifest.json`,
    };
    return jsonResponse(200, body);
  });

  const ARTIFACT_TYPES: Record<ArtifactFile, string> = {
    "explainer.xml": "application/xml; charset=utf-8",
    "voice-manifest.json": "application/json; charset=utf-8",
  };

  for (const file of Object.keys(ARTIFACT_TYPES) as ArtifactFile[]) {
    app.get(`/api/a/:slug/${file}`, deps.ipLimit, async (c) => {
      const job = await liveBySlug(c.req.param("slug"));
      assertViewable(job, c.var.user);
      if (!job.artifactPrefix) throw notFound();
      const bytes = await deps.artifacts.read(job.artifactPrefix, file);
      if (!bytes) throw notFound();
      return new Response(bytes, {
        status: 200,
        headers: {
          "content-type": ARTIFACT_TYPES[file],
          "cache-control": "private, no-store",
          "x-content-type-options": "nosniff",
          "content-security-policy": "default-src 'none'; sandbox",
          "content-disposition": "attachment",
        },
      });
    });
  }

  app.post("/api/a/:slug/report", deps.requireUser, async (c) => {
    const slug = c.req.param("slug");
    if (!isSlug(slug)) throw notFound();
    const user = c.var.user;
    if (!user) throw new HttpError(401, "UNAUTHENTICATED", "Sign in to continue.");
    deps.assertEligible(user);
    const hit = deps.reportLimiter.hit(user.id);
    if (!hit.allowed) throw new RateLimitedError(hit.retryAfterSec);
    await deps.verifyHuman(c, user);
    const body = await readJsonObject(c.req.raw);
    const reason = REASONS.find((r) => r === body.reason);
    if (!reason) throw new HttpError(400, "INVALID_INPUT", `reason must be one of: ${REASONS.join(", ")}.`);
    const detail = body.detail;
    if (detail !== undefined && (typeof detail !== "string" || detail.length > MAX_DETAIL)) {
      throw new HttpError(400, "INVALID_INPUT", `detail must be a string of at most ${MAX_DETAIL} characters.`);
    }
    const job = await liveBySlug(slug);
    assertViewable(job, user);
    if (job.ownerId === user.id) throw new HttpError(400, "INVALID_INPUT", "You cannot report your own explainer.");
    const created = await deps.reports.create(
      job.id,
      user.id,
      reason,
      detail === undefined || detail === "" ? undefined : detail,
    );
    if (created === "duplicate") throw new HttpError(409, "ALREADY_REPORTED", "You already reported this explainer.");
    logger.info("report.created", { slug: job.slug, reason });
    const reporters = await deps.reports.listEligibleOpenReporters(job.id, {
      createdBefore: new Date(Date.now() - REPORTER_MIN_ACCOUNT_AGE_MS),
    });
    if (
      reporters.length >= REPORT_UNLIST_THRESHOLD &&
      (await deps.jobStore.setVisibility(job.id, "unlisted", { onlyIf: "public", onlyUnreviewed: true }))
    ) {
      await deps.artifacts.withdraw(job.id, { copies: true });
      const copies = await deps.jobStore.unlistCopies(job.id);
      logger.info("report.auto_unlisted", { slug: job.slug, reporters: reporters.length, copiesUnlisted: copies });
      try {
        await deps.audit.record({
          actorId: "system",
          action: "job.auto_unlist",
          targetType: "job",
          targetId: job.slug,
          meta: { reporterIds: reporters, copiesUnlisted: copies },
        });
      } catch (e) {
        logger.error("report.audit_write_failed", { slug: job.slug, error: e instanceof Error ? e.name : "unknown" });
      }
    }
    return emptyResponse(204);
  });

  app.get("/api/jobs/mine", deps.requireUser, async (c) => {
    const user = c.var.user;
    if (!user) throw new HttpError(401, "UNAUTHENTICATED", "Sign in to continue.");
    const page = await deps.jobStore.listMine(user.id, {
      cursor: cursorOf(c.req.query("cursor")),
      limit: GALLERY_PAGE,
    });
    const flaggedIds = page.items.filter((j) => j.moderationStatus === "flagged").map((j) => j.id);
    const pii = new Set(await deps.reports.privacyFlagged(flaggedIds));
    const body: MineResponse = {
      items: page.items.map((j) => ({
        id: j.id,
        slug: j.slug,
        title: j.title ?? null,
        status: j.status,
        visibility: j.visibility,
        moderationStatus: j.moderationStatus,
        ...(pii.has(j.id) ? { moderationReason: "pii" as const } : {}),
        createdAt: iso(j.createdAt),
        durationS: j.durationS ?? null,
        voice: toVoice(j.voice),
      })),
      nextCursor: page.nextCursor,
    };
    return jsonResponse(200, body);
  });

  return app;
}
