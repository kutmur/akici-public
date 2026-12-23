import { randomUUID } from "node:crypto";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { compress } from "hono/compress";
import { z } from "zod";
import { buildSceneHostDocument, SCENE_FRAME_PATH } from "../../player/scene-runtime";
import {
  CapacityExhaustedError,
  ConfigError,
  PromptRejectedError,
  RateLimitedError,
  TurnstileFailedError,
} from "../../core/errors";
import type { Job, JobRuntime, Logger } from "../../core/ports";
import { InsufficientCreditsError, type QuotaKind } from "../../core/ports/credit-ledger";
import { isSlug, type StoredJob } from "../../core/ports/job-store";
import type { QuotaService } from "../../core/ports/quota";
import type { UserRecord, UserStore } from "../../core/ports/users";
import type { StoragePort } from "../../core/ports/storage";
import { cacheVersionFor } from "../../core/model-key";
import { promptHash } from "../../core/prompt-hash";
import type {
  ExplainerListResponse,
  JobArtifactsResponse,
  JobQueueFields,
  JobResponse,
  JobSnapshot,
} from "../../shared/contracts";
import { DEFAULT_VOICE, VOICES } from "../../shared/voices";
import type { TurnstileAction } from "../../shared/turnstile";
import pkg from "../../../package.json";
import { assertCanGenerate, optionalAuth, requireAdmin, requireUser, toHttpError } from "../auth";
import type { Container } from "../container";
import { isJobId, newJobId } from "../jobs/repository";
import { QueueClosedError, QueueFullError } from "../pipeline/errors";
import { redact } from "../redact";
import type { AppEnv } from "./env";
import { originSecretGuard } from "./origin-secret";
import { captureServerError } from "../observability/capture";
import type { PublicObservability } from "../observability/settings";
import { isServerPath } from "../../shared/server-paths";
import { corsMiddleware } from "./cors";
import { csrfGuard } from "./csrf";
import { createKeyedMutex } from "./keyed-mutex";
import { requestContext } from "./request-id";
import { createSeoRoutes } from "./seo";
import { describeModels, isExplicitEvren, isKnownModel, plannedModel, providerOfModel } from "../llm/catalog";
import { refundWithRetry, SOURCE_DELETED } from "../refund-policy";
import { createJobDeleter, type JobDeleter } from "../jobs/delete";
import { createAccountRoutes } from "./routes/account";
import { createAdminRoutes } from "./routes/admin";
import { createFeedbackRoutes } from "./routes/feedback";
import { createGalleryRoutes, GALLERY_PAGE } from "./routes/gallery";
import { createIndexLoader, isPublicItem, renderNoindex, renderOg } from "./og";
import { decodePathTail, fileResponse, mimeFor, resolveInside } from "./file-serve";
import { SSE_HEADERS, SSE_KEEP_ALIVE, SSE_OPEN, sseEvent } from "./sse";
import {
  clientIp,
  cloudflareOnlyFromEnv,
  emptyResponse,
  errorResponse,
  HttpError,
  jsonResponse,
  readBody,
  trustProxyFromEnv,
  trustProxyHopsFromEnv,
} from "./util";

export interface AppDeps {
  getContainer: () => Container | Promise<Container>;
  logger: Logger;
  sse?: { keepAliveMs: number; maxConnections?: number; maxPerIp?: number };

  hsts?: boolean;

  trustProxy?: boolean;

  trustProxyHops?: number;

  cloudflareOnly?: boolean;

  originSecret?: string;
  storage?: Pick<StoragePort, "publicUrl">;

  staticDir?: string;
  localFiles?: { dir: string; prefix: "/files" };

  publicBaseUrl?: string;

  csp?: CspOptions;

  publicConfig?: PublicObservability;

  ogImageUrl?: string;

  legacyVoiceDir?: string;

  corsAllowedOrigins?: readonly string[];

  submitDeadlineMs?: number;
}

export type PublicJob = Omit<Job, "result"> &
  Pick<JobSnapshot, "slug"> &
  JobQueueFields & {
    result?: { name: string };
    model?: { requested: string; actual: string };
  };

export function toPublicJob(job: Job, queuePosition?: number): PublicJob {
  const out: PublicJob = {
    id: job.id,
    input: job.input,
    status: job.status,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };
  if (job.progress) out.progress = job.progress;
  if (job.error) out.error = job.error;
  if (job.result) out.result = { name: job.result.name };
  if (job.status === "queued" && queuePosition !== undefined) out.queuePosition = queuePosition;
  return out;
}

function publicWithQueue(c: Container, job: Job): PublicJob {
  return toPublicJob(job, job.status === "queued" ? c.orchestrator.queuePosition(job.id) : undefined);
}

function jobFromStored(j: StoredJob): PublicJob {
  const out: PublicJob = { id: j.id, input: j.input, status: j.status, createdAt: j.createdAt, updatedAt: j.updatedAt };
  if (j.slug) out.slug = j.slug;
  if (j.progress) out.progress = j.progress;
  if (j.error) out.error = j.error;
  if (j.status === "ready" && j.title !== undefined) out.result = { name: j.title };
  const actual = j.cost?.llmModel;
  if (j.status === "ready" && j.requestedModel && actual) out.model = { requested: j.requestedModel, actual };
  return out;
}

async function storedJob(c: Container, id: string): Promise<StoredJob | null> {
  return isJobId(id) ? c.jobStore.get(id) : null;
}

async function readyPublicJob(c: Container, job: Job, log: Logger): Promise<PublicJob> {
  const pub = publicWithQueue(c, job);
  if (job.status !== "ready") return pub;
  const stored = await storedJob(c, job.id).catch((e: unknown) => {
    log.warn("job.ready_lookup_failed", { jobId: job.id, error: e instanceof Error ? e.name : "unknown" });
    return null;
  });
  if (stored?.slug) pub.slug = stored.slug;
  if (stored?.requestedModel && stored.cost?.llmModel) {
    pub.model = { requested: stored.requestedModel, actual: stored.cost.llmModel };
  }
  return pub;
}

const notFound = (): HttpError => new HttpError(404, "NOT_FOUND", "Job not found.");

const MAX_TRACKED_OWNERS = 5000;

const createSchema = z.object({
  prompt: z.string().trim().min(3).max(2000),
  language: z.enum(["auto", "tr", "en"]).default("auto"),
  voice: z.enum(VOICES).default(DEFAULT_VOICE),
  forceNew: z.boolean().optional(),
  model: z.string().trim().min(1).max(100).optional(),
});

const TERMINAL = new Set(["ready", "failed"]);

const CONFIG_ERROR_MESSAGE = "The service is temporarily unavailable.";

const QUOTA_MESSAGE = "Daily limit reached. Try again tomorrow.";

function quotaExceeded(): HttpError {
  return new HttpError(403, "INSUFFICIENT_CREDITS", QUOTA_MESSAGE, { kind: "system" });
}

function jobInProgress(): HttpError {
  return new HttpError(429, "JOB_IN_PROGRESS", "Wait for your previous explainer to finish.");
}

export const SUBMIT_DEADLINE_MS = 20_000;

const SERVICE_BUSY_MESSAGE = "The service is busy right now. Try again in a moment.";

function serviceBusy(): HttpError {
  return new HttpError(503, "SERVICE_BUSY", SERVICE_BUSY_MESSAGE);
}

function clientClosed(): HttpError {
  return new HttpError(499, "CLIENT_CLOSED", "The request was cancelled.");
}

const DEFAULT_SSE_MAX_CONNECTIONS = 200;
const DEFAULT_SSE_MAX_PER_IP = 10;
const HSTS = "max-age=31536000; includeSubDomains";

const CAPACITY_MESSAGE = "Daily capacity is used up. Try again tomorrow.";

const VOICE_CAPACITY_MESSAGE = "Today's voice capacity is used up. Try again tomorrow.";

const GEMINI_CAPACITY_MESSAGE =
  "Today's Gemini capacity is used up. Pick another model; Gemini reopens at midnight (Istanbul time).";

function geminiCapacityReached(): HttpError {
  return new HttpError(409, "GEMINI_CAPACITY_REACHED", GEMINI_CAPACITY_MESSAGE, { capacity: "gemini" });
}

const DEFAULT_KEEP_ALIVE_MS = 20_000;

const SIMPLE_ANALYTICS_SCRIPT_ORIGIN = "https://scripts.simpleanalyticscdn.com";
const SIMPLE_ANALYTICS_QUEUE_ORIGIN = "https://queue.simpleanalyticscdn.com";

export interface CspOptions {
  clerkHost?: string;

  cdnBaseUrl?: string;

  apiOrigin?: string;

  sentryOrigin?: string;

  simpleAnalytics?: boolean;
}

export function contentSecurityPolicy(opts: CspOptions = {}): string {
  const clerk = opts.clerkHost ? [`https://${opts.clerkHost}`] : [];

  const clerkProtect = opts.clerkHost ? ["https://*.protect.clerk.com"] : [];
  const clerkProtectConnect = opts.clerkHost ? ["https://*.protect.clerk.com:*"] : [];
  let cdn: string[] = [];
  if (opts.cdnBaseUrl) {
    try {
      cdn = [new URL(opts.cdnBaseUrl).origin];
    } catch {
      cdn = [];
    }
  }
  const api = opts.apiOrigin ? [opts.apiOrigin] : [];
  const turnstile = "https://challenges.cloudflare.com";
  const sentry = opts.sentryOrigin ? [opts.sentryOrigin] : [];
  const analyticsScript = opts.simpleAnalytics ? [SIMPLE_ANALYTICS_SCRIPT_ORIGIN] : [];
  const analyticsQueue = opts.simpleAnalytics ? [SIMPLE_ANALYTICS_QUEUE_ORIGIN] : [];
  const list = (...v: string[]): string => v.join(" ");
  return [
    "default-src 'self'",
    `script-src ${list("'self'", ...clerk, turnstile, ...clerkProtect, ...analyticsScript)}`,
    "style-src 'self' 'unsafe-inline'",
    `img-src ${list("'self'", "data:", "blob:", "https://img.clerk.com", ...analyticsQueue)}`,
    `media-src ${list("'self'", "blob:", ...api, ...cdn)}`,
    `connect-src ${list("'self'", ...api, ...clerk, turnstile, ...clerkProtectConnect, ...cdn, ...sentry, ...analyticsQueue)}`,

    `frame-src ${list("'self'", turnstile, ...clerk, ...clerkProtect)}`,
    "worker-src 'self' blob:",
    "font-src 'self' data:",
    "frame-ancestors 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");
}

export function sceneFrameCsp(): string {
  return [
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    "img-src data: blob:",
    "font-src data:",
    "connect-src 'none'",
    "frame-ancestors 'self'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
}

export const CONTENT_SECURITY_POLICY = contentSecurityPolicy();

const PERMISSIONS_POLICY = "camera=(), microphone=(), geolocation=(), payment=(), usb=()";

export function securityHeaders(csp: string): Readonly<Record<string, string>> {
  return {
    "x-content-type-options": "nosniff",
    "referrer-policy": "strict-origin-when-cross-origin",
    "x-frame-options": "SAMEORIGIN",
    "content-security-policy": csp,
    "permissions-policy": PERMISSIONS_POLICY,
    "cross-origin-opener-policy": "same-origin-allow-popups",
  };
}

export const SECURITY_HEADERS: Readonly<Record<string, string>> = securityHeaders(CONTENT_SECURITY_POLICY);

const IMMUTABLE = "public, max-age=31536000, immutable";

function methodNotAllowed(): never {
  throw new HttpError(405, "METHOD_NOT_ALLOWED", "Method not allowed.");
}

const OPERATIONAL_CODES: ReadonlySet<string> = new Set([
  "CAPACITY_EXHAUSTED",
  "QUEUE_FULL",
  "QUEUE_CLOSED",
  "SERVICE_BUSY",
  "TURNSTILE_UNAVAILABLE",
  "MODERATION_UNAVAILABLE",
]);

export function createApp(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>({ strict: false });
  const headers = securityHeaders(contentSecurityPolicy(deps.csp));
  const keepAliveMs = deps.sse?.keepAliveMs ?? DEFAULT_KEEP_ALIVE_MS;
  const submitDeadlineMs = deps.submitDeadlineMs ?? SUBMIT_DEADLINE_MS;
  const sseMax = deps.sse?.maxConnections ?? DEFAULT_SSE_MAX_CONNECTIONS;
  const ssePerIp = deps.sse?.maxPerIp ?? DEFAULT_SSE_MAX_PER_IP;
  const trustProxy = deps.trustProxy ?? trustProxyFromEnv();
  const proxyHops = deps.trustProxyHops ?? trustProxyHopsFromEnv();
  const hsts = deps.hsts ?? process.env.NODE_ENV === "production";
  const cloudflareOnly = deps.cloudflareOnly ?? cloudflareOnlyFromEnv();
  const ipOfRequest = (cx: Context): string | undefined =>
    clientIp(cx, trustProxy, proxyHops, deps.logger, cloudflareOnly);

  const verifyHuman = async (
    c: Pick<Container, "turnstile">,
    token: string | undefined,
    ip: string | undefined,
    userId: string,
    action: TurnstileAction,
  ): Promise<void> => {
    if (!c.turnstile) return;
    const outcome = await c.turnstile.verify(token, ip ?? null, action);
    if (outcome === "invalid") throw new TurnstileFailedError();
    if (outcome === "unavailable") {
      if (!c.turnstile.failOpen) {
        throw new HttpError(503, "TURNSTILE_UNAVAILABLE", "The human check is unavailable. Try again shortly.");
      }
      deps.logger.warn("turnstile.fail_open", { userId });
    }
  };

  const localFilesPrefix = deps.localFiles?.prefix;
  const recentOwners = new Map<string, string>();

  const quotaMutex = createKeyedMutex();
  const trackOwner = (id: string, owner: string): void => {
    recentOwners.set(id, owner);
    if (recentOwners.size > MAX_TRACKED_OWNERS) {
      const oldest = recentOwners.keys().next().value;
      if (oldest !== undefined) recentOwners.delete(oldest);
    }
  };

  const afterSubmit = async (
    jobId: string,
    userId: string,
    bill: () => Promise<void>,
    kind: QuotaKind,
    c: Container,
  ): Promise<number | undefined> => {
    const failed = (step: string, e: unknown): void =>
      deps.logger.error("job.post_submit_failed", { jobId, step, error: e instanceof Error ? e.name : "unknown" });
    try {
      trackOwner(jobId, userId);
    } catch (e) {
      failed("track_owner", e);
    }
    try {
      await bill();
    } catch (e) {
      failed("bill_intent", e);
    }
    try {
      return await c.ledger.get(kind, userId);
    } catch (e) {
      failed("balance", e);
      return undefined;
    }
  };

  const cacheSourceGone = async (c: Container, jobId: string, sourceId: string): Promise<boolean> => {
    await c.orchestrator.flushPersistence(jobId);
    if (await c.jobStore.get(jobId)) return false;
    const source = await c.jobStore.get(sourceId);
    return !source || source.deletedAt !== null;
  };

  const ownerOf = async (c: Container, id: string): Promise<string | null | undefined> => {
    if (!isJobId(id)) return undefined;
    const known = recentOwners.get(id);
    if (known !== undefined) return known;
    const row = await c.jobStore.get(id);
    return row ? (row.ownerId ?? null) : undefined;
  };

  const assertVisible = async (c: Container, id: string, viewer: UserRecord | undefined): Promise<void> => {
    const owner = await ownerOf(c, id);
    if (owner === undefined || (owner !== null && owner !== viewer?.id)) throw notFound();
  };
  let sseOpen = 0;
  const sseByIp = new Map<string, number>();

  const acquireSse = (ip: string | undefined): (() => void) | undefined => {
    if (sseOpen >= sseMax) return undefined;

    if (ip !== undefined && (sseByIp.get(ip) ?? 0) >= ssePerIp) return undefined;
    sseOpen++;
    if (ip !== undefined) sseByIp.set(ip, (sseByIp.get(ip) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      sseOpen--;
      if (ip === undefined) return;
      const n = (sseByIp.get(ip) ?? 1) - 1;
      if (n <= 0) sseByIp.delete(ip);
      else sseByIp.set(ip, n);
    };
  };
  const container = async (): Promise<Container> => await deps.getContainer();

  app.use("*", requestContext(deps.logger));

  app.use("*", async (c, next) => {
    await next();
    for (const [k, v] of Object.entries(headers)) {
      if (k === "content-security-policy" && c.res.headers.has(k)) continue;
      c.res.headers.set(k, v);
    }
    const crossOriginMedia = localFilesPrefix !== undefined && c.req.path.startsWith(`${localFilesPrefix}/`);
    if (!crossOriginMedia && !c.res.headers.has("access-control-allow-origin")) {
      c.res.headers.set("cross-origin-resource-policy", "same-origin");
    }
    if (hsts) c.res.headers.set("strict-transport-security", HSTS);
  });

  const originGuard = originSecretGuard(deps.originSecret ?? process.env.ORIGIN_SECRET);
  if (originGuard) app.use("*", originGuard);

  app.use("*", compress());

  let resolved: Container | undefined;
  const live = (): Container => {
    if (!resolved) throw new ConfigError("The server is not ready yet.");
    return resolved;
  };
  const deleterOf = (c: Container): JobDeleter =>
    createJobDeleter({
      repository: c.repository,
      cancel: (id, reason) => c.orchestrator.cancel(id, reason),
      ownerOf: (id) => ownerOf(c, id),
      jobStore: c.jobStore,
      artifacts: c.artifactVisibility,
      storage: c.storage,
      reports: c.reports,
      logger: deps.logger,
    });

  const corsOrigins = new Set(deps.corsAllowedOrigins ?? []);
  if (corsOrigins.size > 0) app.use("/api/*", corsMiddleware(corsOrigins));
  app.use(
    "/api/*",
    csrfGuard({
      publicBaseUrl: deps.publicBaseUrl ?? process.env.PUBLIC_BASE_URL,
      trustProxy,
      allowedOrigins: corsOrigins,
    }),
  );
  let authMw: { c: Container; mw: MiddlewareHandler<AppEnv> } | undefined;
  app.use("/api/*", async (cx, next) => {
    const c = await container();
    resolved = c;
    if (authMw?.c !== c) {
      authMw = {
        c,
        mw: optionalAuth({ authenticator: c.authenticator, users: c.users, adminUserIds: c.auth.adminUserIds }),
      };
    }
    return authMw.mw(cx, next);
  });
  const users: UserStore = {
    upsertFromAuth: (u) => live().users.upsertFromAuth(u),
    get: (id) => live().users.get(id),
    acceptTerms: (id, version) => live().users.acceptTerms(id, version),
    setBanned: (id, banned) => live().users.setBanned(id, banned),
    setRole: (id, role) => live().users.setRole(id, role),
    setBannedAudited: (id, banned, entry) => live().users.setBannedAudited(id, banned, entry),
  };
  const quotaService: QuotaService = { remaining: (o) => live().quota.remaining(o) };
  app.route(
    "/",
    createAccountRoutes({
      users,
      quota: quotaService,
      spendRemaining: () => live().spend.remaining(),
      llmInfo: async () => {
        const c = live();
        const rem = await c.spend.remaining();
        return describeModels(c.llmCatalog, rem.usd < c.limits.jobCostReserveUsd);
      },
      get fallbackAvailable() {
        return live().llmCatalog.evrenAvailable;
      },
      get reserveUsd() {
        return live().limits.jobCostReserveUsd;
      },
      get auth() {
        return live().auth;
      },
      get abuse() {
        return live().abuse;
      },
      logger: deps.logger,
      requireUser: requireUser(),
      publicConfig: deps.publicConfig,
    }),
  );
  app.route(
    "/",
    createAdminRoutes({
      users,
      get jobStore() {
        return live().jobStore;
      },
      get reports() {
        return live().reports;
      },
      get artifacts() {
        return live().artifactVisibility;
      },
      credits: {
        searchUsers: (q, o) => live().creditAdmin.searchUsers(q, o),
        grant: (id, add, actor) => live().creditAdmin.grant(id, add, actor),
      },
      audit: {
        record: (e) => live().audit.record(e),
        list: (o) => live().audit.list(o),
      },
      deleteJob: (job, actor) => deleterOf(live()).remove(job, actor),
      requireAdmin: requireAdmin(),
      logger: deps.logger,
      get evrenQuota() {
        return live().evrenQuota;
      },
    }),
  );

  app.route(
    "/",
    createFeedbackRoutes({
      get jobStore() {
        return live().jobStore;
      },
      get feedback() {
        return live().feedback;
      },
      assertEligible: (user) => assertCanGenerate(user, live().auth),
      feedbackLimiter: { hit: (k) => live().rateLimiters.feedback.hit(k) },
      requireUser: requireUser(),
      logger: deps.logger,
    }),
  );

  app.route(
    "/",
    createGalleryRoutes({
      get jobStore() {
        return live().jobStore;
      },
      get reports() {
        return live().reports;
      },
      get storage() {
        return live().storage;
      },
      get artifacts() {
        return live().artifactVisibility;
      },
      assertEligible: (user) => assertCanGenerate(user, live().auth),
      verifyHuman: (cx, user) =>
        verifyHuman(live(), cx.req.header("x-turnstile-token"), ipOfRequest(cx), user.id, "report"),
      audit: { record: (e) => live().audit.record(e) },
      reportLimiter: { hit: (k) => live().rateLimiters.report.hit(k) },
      requireUser: requireUser(),
      ipLimit: async (cx, next) => {
        const hit = live().rateLimiters.gallery.hit(ipOfRequest(cx) ?? "unknown");
        if (!hit.allowed) throw new RateLimitedError(hit.retryAfterSec);
        await next();
      },
      logger: deps.logger,
    }),
  );

  app.get("/healthz", async (c) => {
    let db: boolean;
    try {
      const cc = await container();
      db = await cc.dbHealthy();
    } catch {
      db = false;
    }
    return c.json({ ok: db, db, version: process.env.APP_VERSION || pkg.version }, db ? 200 : 503, {
      "cache-control": "no-store",
    });
  });

  app.get("/api/anlatimlar", async () => {
    const page = await (await container()).jobStore.listPublic({ limit: GALLERY_PAGE });
    const body: ExplainerListResponse = {
      anlatimlar: page.items.map(({ slug, title, createdAt, durationS }) => ({
        slug,
        title: title ?? "",
        createdAt,
        durationS: durationS ?? 0,
      })),
    };
    return jsonResponse(200, body);
  });
  app.all("/api/anlatimlar", methodNotAllowed);

  app.post("/api/jobs", requireUser(), async (cx) => {
    const c = await container();
    const user = cx.var.user;
    if (!user) throw new HttpError(401, "UNAUTHENTICATED", "Sign in to continue.");

    assertCanGenerate(user, c.auth);

    const ip = ipOfRequest(cx);
    const rateKey = ip ?? "unknown";
    for (const limiter of [c.rateLimiters.perMin, c.rateLimiters.perHour]) {
      const hit = limiter.hit(rateKey);
      if (!hit.allowed) throw new RateLimitedError(hit.retryAfterSec);
    }
    await verifyHuman(c, cx.req.header("x-turnstile-token"), ip, user.id, "generate");
    const userHit = c.rateLimiters.jobsPerUser.hit(user.id);
    if (!userHit.allowed) throw new RateLimitedError(userHit.retryAfterSec);

    let raw: unknown;
    try {
      raw = JSON.parse(await readBody(cx.req.raw));
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(400, "INVALID_INPUT", "Request body must be valid JSON.", { issues: [] });
    }
    const parsed = createSchema.safeParse(raw);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
      throw new HttpError(400, "INVALID_INPUT", "Invalid job input.", { issues });
    }
    const { voice, forceNew, model } = parsed.data;
    if (model !== undefined && !isKnownModel(c.llmCatalog, model)) {
      throw new HttpError(400, "INVALID_MODEL", "Unknown model.");
    }
    const kind: QuotaKind = "system";
    return quotaMutex.run(user.id, async () => {
      const hitsPossible = c.cache.enabled && !forceNew;
      const assertNoActiveJob = (): void => {
        if (user.role !== "admin" && c.orchestrator.hasActiveJob(user.id)) throw jobInProgress();
      };
      if (!hitsPossible) assertNoActiveJob();
      const freeHitsPossible = hitsPossible && c.cache.charge === 0;
      if (!freeHitsPossible && (await c.ledger.get(kind, user.id)) < 1) throw quotaExceeded();
      const explicitGemini = model !== undefined && providerOfModel(c.llmCatalog, model) === "gemini";
      const evrenAlternative = c.llmCatalog.evrenAvailable && c.llmCatalog.evren.length > 0;
      if (explicitGemini && evrenAlternative && (await c.spend.remaining()).usd < c.limits.jobCostReserveUsd) {
        throw geminiCapacityReached();
      }

      const clientSignal = cx.req.raw.signal;
      const submitTimeout = AbortSignal.timeout(submitDeadlineMs);
      const submitSignal = AbortSignal.any([clientSignal, submitTimeout]);
      const assertClientConnected = (): void => {
        if (!clientSignal.aborted) return;
        deps.logger.info("job.client_gone", { userId: user.id });
        throw clientClosed();
      };
      const assertWithinDeadline = (step: string): void => {
        assertClientConnected();
        if (!submitTimeout.aborted) return;
        deps.logger.warn("job.submit_deadline", { userId: user.id, step, deadlineMs: submitDeadlineMs });
        throw serviceBusy();
      };

      const moderation = await c.moderator.check(parsed.data.prompt, submitSignal);
      if (moderation.status === "flagged") {
        deps.logger.info("moderation.flagged", {
          userId: user.id,
          categories: (moderation.categories ?? []).join(","),
        });
        throw new PromptRejectedError("This prompt cannot be used because it violates the content policy.");
      }
      assertWithinDeadline("moderation");
      if (moderation.status === "unavailable") {
        if (c.moderationFailClosed) {
          deps.logger.warn("moderation.unavailable_rejected", {
            userId: user.id,
            ...(moderation.reason ? { reason: moderation.reason } : {}),
          });
          if (moderation.reason === "busy") throw serviceBusy();
          throw new HttpError(503, "MODERATION_UNAVAILABLE", "The content check is unavailable. Try again shortly.");
        }
        deps.logger.warn("moderation.unavailable_allowed", { userId: user.id });
      }

      const intent = await c.intent.decide(parsed.data.prompt, submitSignal);
      let intentSettled = false;
      const billIntent = async (outcome: string, carried: boolean): Promise<void> => {
        if (intentSettled) return;
        intentSettled = true;
        deps.logger.info("intent.cost", { costCr: intent.costCr, mode: intent.mode, outcome });
        if (carried || !(intent.costCr > 0)) return;
        try {
          await c.spend.commit(`intent:${randomUUID()}`, {
            provider: "evren",
            usd: 0,
            cr: intent.costCr,
            countUsd: false,
          });
        } catch (e) {
          deps.logger.warn("intent.spend_commit_failed", { error: e instanceof Error ? e.name : "unknown" });
        }
      };
      try {
        assertWithinDeadline("intent");
        const cacheVersion = cacheVersionFor(
          plannedModel(c.llmCatalog, model, false),
          c.llmCatalog.gemini?.id,
          intent.mode,
        );

        const input = { prompt: parsed.data.prompt, language: parsed.data.language };

        const hash = promptHash(input.prompt);
        const languageFits = (j: StoredJob): boolean =>
          input.language === "auto" || input.language === j.input.language;
        if (hitsPossible) {
          const found = await c.jobStore.findReadyByPromptHash(hash, cacheVersion, voice);
          const hit = found && languageFits(found) ? found : undefined;
          if (hit) {
            assertClientConnected();
            let balance: number;
            try {
              balance =
                c.cache.charge > 0
                  ? await c.ledger.debit(`cache:${hit.id}:${randomUUID()}`, kind, user.id)
                  : await c.ledger.get(kind, user.id);
            } catch (e) {
              if (e instanceof InsufficientCreditsError) throw quotaExceeded();
              throw e;
            }
            await billIntent("cache_hit", false);
            deps.logger.info("job.cache_hit", { slug: hit.slug, promptLength: input.prompt.length });
            return jsonResponse(202, { cached: true, cacheMode: "hit", slug: hit.slug, balance });
          }

          assertNoActiveJob();

          const source = await c.jobStore.findCacheSource(hash, cacheVersion);
          if (source && languageFits(source)) {
            const limited = c.rateLimiters.cacheVoice.hit(user.id);
            if (!limited.allowed) throw new RateLimitedError(limited.retryAfterSec);
            const rem = await c.spend.remaining();
            if (rem.cr !== null && rem.cr <= 0) {
              throw new HttpError(503, "CAPACITY_EXHAUSTED", VOICE_CAPACITY_MESSAGE, { capacity: "cr" });
            }
            const voiceJobId = newJobId();
            assertClientConnected();
            try {
              await c.ledger.debit(voiceJobId, kind, user.id);
            } catch (e) {
              if (e instanceof InsufficientCreditsError) throw quotaExceeded();
              throw e;
            }
            let job: Job;
            try {
              job = c.orchestrator.submitFromCache(
                source,
                input,
                {
                  quotaKind: "cache",
                  ownerId: user.id,
                  moderationStatus: "pending",
                  voice,
                  visibility: "public",
                  promptVersion: cacheVersion,
                  requestedModel: model,
                  intent,
                  cacheSourceJobId: source.id,
                },
                { id: voiceJobId },
              );
            } catch (e) {
              await refundWithRetry(c.ledger, voiceJobId, deps.logger, { kind, ownerId: user.id });
              if (e instanceof QueueFullError) throw new HttpError(429, "QUEUE_FULL", e.message);
              if (e instanceof QueueClosedError) throw new HttpError(503, "QUEUE_CLOSED", e.message);
              throw e;
            }
            if (await cacheSourceGone(c, job.id, source.id)) {
              if (await refundWithRetry(c.ledger, voiceJobId, deps.logger, { kind, ownerId: user.id })) {
                c.skipSettlement?.(job.id);
              }
              c.orchestrator.cancel(job.id, SOURCE_DELETED);
              deps.logger.info("job.cache_source_gone", { promptLength: input.prompt.length });
            } else {
              const balance = await afterSubmit(job.id, user.id, () => billIntent("cache_voice", true), kind, c);
              deps.logger.info("job.cache_voice", { voice, promptLength: input.prompt.length });
              return jsonResponse(202, {
                job: await readyPublicJob(c, c.repository.get(job.id) ?? job, deps.logger),
                ...(balance !== undefined ? { balance } : {}),
                cached: true,
                cacheMode: "voice",
                slug: source.slug,
              });
            }
          }
        }

        if ((await c.ledger.get(kind, user.id)) < 1) throw quotaExceeded();
        if (!c.systemLlmConfigured) {
          throw new HttpError(503, "CONFIG_ERROR", "No LLM provider is configured.");
        }

        const runtime: JobRuntime = {
          quotaKind: kind,
          ownerId: user.id,

          moderationStatus: moderation.status === "unavailable" ? "unavailable" : "pending",
          voice,
          visibility: "public",
          promptVersion: cacheVersion,
          requestedModel: model,
          intent,
        };

        const rem = await c.spend.remaining();
        if (rem.cr !== null && rem.cr <= 0) {
          throw new HttpError(503, "CAPACITY_EXHAUSTED", VOICE_CAPACITY_MESSAGE, { capacity: "cr" });
        }
        const capacityError = (): HttpError =>
          new HttpError(503, "CAPACITY_EXHAUSTED", CAPACITY_MESSAGE, { capacity: "usd" });
        const needsGemini = !isExplicitEvren(c.llmCatalog, model);
        if (needsGemini && rem.usd < c.limits.jobCostReserveUsd) {
          if (!evrenAlternative) throw capacityError();
          if (explicitGemini) throw geminiCapacityReached();
          runtime.geminiCapped = true;
        }

        const id = newJobId();
        if (needsGemini && !runtime.geminiCapped) {
          try {
            await c.spend.reserve(id, c.limits.jobCostReserveUsd);
          } catch (e) {
            if (!(e instanceof CapacityExhaustedError)) throw e;
            if (!evrenAlternative) throw capacityError();
            if (explicitGemini) throw geminiCapacityReached();
            runtime.geminiCapped = true;
          }
        }
        const holdsReservation = needsGemini && !runtime.geminiCapped;
        runtime.promptVersion = cacheVersionFor(
          plannedModel(c.llmCatalog, model, runtime.geminiCapped === true),
          c.llmCatalog.gemini?.id,
          intent.mode,
        );
        try {
          assertClientConnected();
          await c.ledger.debit(id, kind, user.id);
        } catch (e) {
          if (holdsReservation) await c.spend.release(id);
          if (e instanceof InsufficientCreditsError) throw quotaExceeded();
          throw e;
        }
        let job: Job;
        try {
          job = c.orchestrator.submit(input, runtime, { id, requestId: cx.var.requestId });
        } catch (e) {
          if (holdsReservation) await c.spend.release(id);
          await refundWithRetry(c.ledger, id, deps.logger, { kind, ownerId: user.id });
          if (e instanceof QueueFullError) throw new HttpError(429, "QUEUE_FULL", e.message);
          if (e instanceof QueueClosedError) throw new HttpError(503, "QUEUE_CLOSED", e.message);
          throw e;
        }
        const balance = await afterSubmit(job.id, user.id, () => billIntent("job", true), kind, c);
        return jsonResponse(202, {
          job: await readyPublicJob(c, c.repository.get(job.id) ?? job, deps.logger),
          ...(balance !== undefined ? { balance } : {}),
        });
      } catch (e) {
        await billIntent("rejected", false);
        throw e;
      }
    });
  });
  app.all("/api/jobs", methodNotAllowed);

  const assertNotDeleted = async (c: Container, job: Job): Promise<void> => {
    if (!TERMINAL.has(job.status)) return;
    const stored = await storedJob(c, job.id);
    if (stored?.deletedAt) throw notFound();
  };

  app.get("/api/jobs/:id", async (cx) => {
    const c = await container();
    const id = cx.req.param("id");
    await assertVisible(c, id, cx.var.user);
    const job = c.repository.get(id);
    if (job) {
      await assertNotDeleted(c, job);
      return jsonResponse(200, { job: await readyPublicJob(c, job, deps.logger) } satisfies JobResponse);
    }
    const stored = await storedJob(c, id);
    if (!stored || stored.deletedAt !== null) throw new HttpError(404, "NOT_FOUND", "Job not found.");
    return jsonResponse(200, { job: jobFromStored(stored) } satisfies JobResponse);
  });

  async function cancelJob(id: string, viewer: UserRecord | undefined): Promise<PublicJob> {
    const c = await container();
    const owner = await ownerOf(c, id);
    if (owner === undefined) throw notFound();

    if (owner === null) {
      if (!viewer) throw new HttpError(401, "UNAUTHENTICATED", "Sign in to continue.");
      throw notFound();
    }
    if (viewer?.id !== owner) throw notFound();
    const job = c.repository.get(id);
    if (!job) {
      const stored = await storedJob(c, id);
      if (!stored) throw new HttpError(404, "NOT_FOUND", "Job not found.");
      throw new HttpError(409, "NOT_CANCELLABLE", "Job has already finished.", { status: stored.status });
    }
    if (TERMINAL.has(job.status) || !c.orchestrator.cancel(id)) {
      throw new HttpError(409, "NOT_CANCELLABLE", "Job has already finished.", { status: job.status });
    }
    return toPublicJob(c.repository.get(id) ?? job);
  }

  app.delete("/api/jobs/:id", async (cx) => {
    const id = cx.req.param("id");
    const c = await container();
    const running = c.repository.get(id);

    if (running && !TERMINAL.has(running.status)) {
      await cancelJob(id, cx.var.user);
      return emptyResponse(204);
    }

    const viewer = cx.var.user;
    const stored = await storedJob(c, id);

    if (stored && stored.deletedAt === null && stored.ownerId === null && !viewer) {
      throw new HttpError(401, "UNAUTHENTICATED", "Sign in to continue.");
    }
    if (!stored || stored.deletedAt !== null || !viewer || stored.ownerId !== viewer.id) throw notFound();
    if (!TERMINAL.has(stored.status)) {
      throw new HttpError(409, "JOB_NOT_DELETABLE", "Job is still running.", { status: stored.status });
    }
    const outcome = await deleterOf(c).remove(stored, { kind: "owner", userId: viewer.id });
    if (!outcome.deleted) throw notFound();
    deps.logger.info("job.deleted", { id, copiesDeleted: outcome.copiesDeleted, reportsClosed: outcome.reportsClosed });
    if (outcome.purgeFailed) deps.logger.error("job.delete_purge_failed", { id });
    return emptyResponse(204);
  });
  app.all("/api/jobs/:id", methodNotAllowed);

  app.post("/api/jobs/:id/cancel", async (cx) => {
    return jsonResponse(202, { job: await cancelJob(cx.req.param("id"), cx.var.user) });
  });
  app.all("/api/jobs/:id/cancel", methodNotAllowed);

  async function lookup(
    c: Container,
    id: string,
    opts: { memoryFirst?: boolean } = {},
  ): Promise<{ job?: Job; stored?: StoredJob }> {
    const job = c.repository.get(id);
    if (job && opts.memoryFirst) {
      await assertNotDeleted(c, job);
      return { job };
    }
    const stored = (await storedJob(c, id)) ?? undefined;
    if ((!job && !stored) || stored?.deletedAt) throw new HttpError(404, "NOT_FOUND", "Job not found.");
    return { job, stored };
  }

  async function assertResultVisible(
    c: Container,
    id: string,
    stored: StoredJob | undefined,
    viewer: UserRecord | undefined,
  ): Promise<void> {
    if (stored && isPublicItem(stored)) return;
    const owner = await ownerOf(c, id);
    if (owner === undefined || (owner !== null && owner !== viewer?.id)) throw notFound();
  }

  app.get("/api/jobs/:id/result", async (cx) => {
    const c = await container();
    const id = cx.req.param("id");
    const { job, stored } = await lookup(c, id);
    await assertResultVisible(c, id, stored, cx.var.user);
    const status = job?.status ?? stored?.status;
    if (status !== "ready") throw new HttpError(409, "NOT_READY", "Job is not ready.", { status });
    let xml: string;
    if (stored?.artifactPrefix) {
      const bytes = await c.artifactVisibility.read(stored.artifactPrefix, "explainer.xml");
      if (!bytes) throw new HttpError(404, "NOT_FOUND", "Job not found.");
      xml = new TextDecoder().decode(bytes);
    } else {
      try {
        xml = await c.artifacts.readExplainer(id);
      } catch (e) {
        if (e instanceof Error && (/Invalid job id/.test(e.message) || ("code" in e && e.code === "ENOENT")))
          throw new HttpError(404, "NOT_FOUND", "Job not found.");
        throw e;
      }
    }
    return new Response(xml, {
      status: 200,
      headers: {
        "content-type": "application/xml; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; sandbox",
        "content-disposition": "attachment",
      },
    });
  });
  app.all("/api/jobs/:id/result", methodNotAllowed);

  app.get("/api/jobs/:id/artifacts", async (cx) => {
    const c = await container();
    const id = cx.req.param("id");
    const { job, stored } = await lookup(c, id);
    await assertResultVisible(c, id, stored, cx.var.user);
    const status = job?.status ?? stored?.status;
    if (status !== "ready") throw new HttpError(409, "NOT_READY", "Job is not ready.", { status });
    const storage = c.storage ?? deps.storage;
    const prefix = stored?.artifactPrefix;
    const title = job?.result?.name ?? stored?.title;
    const publicNow =
      stored !== undefined && !!prefix && isPublicItem(stored) && (await c.artifactVisibility.hasPublicCopy(prefix));
    const body: JobArtifactsResponse | undefined =
      storage && prefix && stored
        ? publicNow
          ? {
              explainerUrl: storage.publicUrl(`${prefix}/explainer.xml`),
              manifestUrl: storage.publicUrl(`${prefix}/voice-manifest.json`),
            }
          : {
              explainerUrl: `/api/a/${encodeURIComponent(stored.slug)}/explainer.xml`,
              manifestUrl: `/api/a/${encodeURIComponent(stored.slug)}/voice-manifest.json`,
            }
        : process.env.NODE_ENV === "production"
          ? undefined
          : { explainerUrl: `/api/jobs/${encodeURIComponent(id)}/result`, manifestUrl: "/voice/manifest.json" };
    if (body === undefined) throw new HttpError(409, "NOT_READY", "Job artifacts are not available.", { status });
    if (title !== undefined) body.title = title;
    return jsonResponse(200, body);
  });
  app.all("/api/jobs/:id/artifacts", methodNotAllowed);

  app.get("/api/jobs/:id/events", async (cx) => {
    const c = await container();
    const id = cx.req.param("id");
    await assertVisible(c, id, cx.var.user);
    const { job, stored } = await lookup(c, id, { memoryFirst: true });
    const release = acquireSse(ipOfRequest(cx));
    if (!release) throw new HttpError(429, "RATE_LIMITED", "Too many open event streams. Try again shortly.");
    const enc = new TextEncoder();
    let cleanup = (): void => {};
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        let closed = false;
        let unsubscribe = (): void => {};
        let unwatchQueue = (): void => {};
        const stopQueueWatch = (): void => {
          unwatchQueue();
          unwatchQueue = () => {};
        };
        let lastPosition: number | undefined;
        let ping: NodeJS.Timeout | undefined; // eslint-disable-line prefer-const
        const close = (): void => {
          if (closed) return;
          closed = true;
          release();
          if (ping) clearInterval(ping);
          unsubscribe();
          stopQueueWatch();
          try {
            controller.close();
          } catch {}
        };
        const write = (chunk: string): void => {
          if (closed) return;
          try {
            controller.enqueue(enc.encode(chunk));
          } catch {
            close();
          }
        };
        cleanup = close;
        cx.req.raw.signal.addEventListener("abort", close, { once: true });
        write(SSE_OPEN);
        if (!job) {
          if (stored) write(sseEvent("job", { job: jobFromStored(stored) }));
          close();
          return;
        }
        let finishing = false;
        const send = (j: Job): void => {
          if (closed || finishing) return;
          if (j.status !== "queued") stopQueueWatch();
          if (j.status === "ready") {
            finishing = true;
            void readyPublicJob(c, j, deps.logger)
              .catch(() => toPublicJob(j))
              .then((pub) => write(sseEvent("job", { job: pub } satisfies JobResponse)))
              .finally(close);
            return;
          }
          const position = j.status === "queued" ? c.orchestrator.queuePosition(id) : undefined;
          lastPosition = position;
          write(sseEvent("job", { job: toPublicJob(j, position) }));
          if (TERMINAL.has(j.status)) close();
        };
        send(job);
        if (closed) return;
        unsubscribe = c.repository.subscribe(id, send);
        if (job.status === "queued") {
          unwatchQueue = c.orchestrator.onQueueChange(() => {
            const current = c.repository.get(id);
            if (current?.status !== "queued") {
              stopQueueWatch();
              return;
            }
            const position = c.orchestrator.queuePosition(id);
            if (position !== undefined && position !== lastPosition) send(current);
          });
        }

        const latest = c.repository.get(id);
        if (latest && latest.updatedAt !== job.updatedAt) send(latest);
        if (closed) {
          unsubscribe();
          stopQueueWatch();
          return;
        }
        ping = setInterval(() => write(SSE_KEEP_ALIVE), keepAliveMs);
        ping.unref();
      },
      cancel() {
        cleanup();
      },
    });
    return new Response(stream, { status: 200, headers: SSE_HEADERS });
  });
  app.all("/api/jobs/:id/events", methodNotAllowed);

  const sceneFrameHtml = buildSceneHostDocument();
  app.get(SCENE_FRAME_PATH, (cx) =>
    cx.body(sceneFrameHtml, 200, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-cache",
      "content-security-policy": sceneFrameCsp(),
    }),
  );

  const local = deps.localFiles;
  if (local) {
    app.get(`${local.prefix}/*`, async (cx) => {
      const tail = new URL(cx.req.url).pathname.slice(local.prefix.length + 1);
      const rel = decodePathTail(tail);
      const file = rel === undefined ? undefined : await resolveInside(local.dir, rel);
      if (!rel || !file) return errorResponse(404, "NOT_FOUND", "Not found.");
      const cacheControl = rel.startsWith("voice/") ? IMMUTABLE : "no-store";
      const res = fileResponse(file, { mime: mimeFor(rel), cacheControl, range: cx.req.header("range") });
      if (corsOrigins.size > 0) {
        res.headers.append("vary", "Origin");
        const origin = cx.req.header("origin")?.trim().toLowerCase();
        if (origin !== undefined && corsOrigins.has(origin)) {
          res.headers.set("access-control-allow-origin", origin);
          res.headers.set("access-control-expose-headers", "content-length, content-range, accept-ranges");
        }
      }
      return res;
    });
  }

  const voiceDir = process.env.NODE_ENV === "production" ? undefined : deps.legacyVoiceDir;
  if (voiceDir) {
    app.get("/voice/*", async (cx) => {
      const rel = decodePathTail(new URL(cx.req.url).pathname.slice("/voice/".length));
      const file = rel === undefined || rel === "" ? undefined : await resolveInside(voiceDir, rel);
      if (!file) return errorResponse(404, "NOT_FOUND", "Not found.");
      return fileResponse(file, { mime: mimeFor(rel ?? ""), cacheControl: "no-cache", range: cx.req.header("range") });
    });
  }

  const staticDir = deps.staticDir;
  async function serveStatic(cx: Context): Promise<Response> {
    const pathname = new URL(cx.req.url).pathname;
    const rel = decodePathTail(pathname.replace(/^\/+/, ""));
    if (rel === undefined) return errorResponse(404, "NOT_FOUND", "Not found.");
    const hit = rel === "" || !staticDir ? undefined : await resolveInside(staticDir, rel);
    if (hit) {
      const cacheControl = rel.startsWith("assets/")
        ? IMMUTABLE
        : rel.endsWith(".html")
          ? "no-cache"
          : "public, max-age=3600";
      return fileResponse(hit, { mime: mimeFor(rel), cacheControl, range: cx.req.header("range") });
    }
    const last = rel.split("/").pop() ?? "";
    if (last.includes(".") || !staticDir) return errorResponse(404, "NOT_FOUND", "Not found.");
    const index = await resolveInside(staticDir, "index.html");
    if (!index) return errorResponse(404, "NOT_FOUND", "Not found.");
    return fileResponse(index, { mime: mimeFor("index.html"), cacheControl: "no-cache" });
  }

  if (staticDir) {
    const loadIndex = createIndexLoader(staticDir);
    const baseUrl = deps.publicBaseUrl ?? process.env.PUBLIC_BASE_URL;
    app.get("/a/:slug", async (cx) => {
      const template = await loadIndex();
      if (template === undefined) return serveStatic(cx);
      let html = renderNoindex(template);
      let status: 200 | 404 = 404;
      const slug = cx.req.param("slug");
      if (isSlug(slug)) {
        try {
          const job = await (await container()).jobStore.getBySlug(slug);
          if (job && job.deletedAt === null) status = 200;
          if (job && isPublicItem(job)) html = renderOg(template, job, baseUrl, deps.ogImageUrl);
        } catch (e) {
          status = 200;
          deps.logger.warn("og.lookup_failed", { error: e instanceof Error ? e.name : "unknown" });
        }
      }
      return new Response(html, {
        status,
        headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" },
      });
    });
  }

  app.route(
    "/",
    createSeoRoutes({
      baseUrl: deps.publicBaseUrl ?? process.env.PUBLIC_BASE_URL,
      listPublic: async (opts) => (await container()).jobStore.listPublic(opts),
    }),
  );

  app.notFound((cx) => {
    const path = new URL(cx.req.url).pathname;
    const spaEligible =
      staticDir !== undefined && (cx.req.method === "GET" || cx.req.method === "HEAD") && !isServerPath(path);
    return spaEligible ? serveStatic(cx) : errorResponse(404, "NOT_FOUND", "Not found.");
  });

  app.onError((e, cx) => {
    const log = cx.var.log;
    const fail = (status: number, code: string, message: string, extra: Record<string, unknown> = {}): Response => {
      if (status >= 500) captureServerError(e, { requestId: cx.var.requestId });
      return errorResponse(status, code, message, extra);
    };
    if (e instanceof HttpError) {
      if (e.status >= 500 && !OPERATIONAL_CODES.has(e.code)) captureServerError(e, { requestId: cx.var.requestId });
      return errorResponse(e.status, e.code, redact(e.message), e.extra);
    }
    if (e instanceof RateLimitedError) {
      const res = errorResponse(429, "RATE_LIMITED", e.message, { retryAfterSec: e.retryAfterSec });
      res.headers.set("retry-after", String(e.retryAfterSec));
      return res;
    }
    if (e instanceof TurnstileFailedError) return errorResponse(403, "TURNSTILE_FAILED", e.message);
    if (e instanceof PromptRejectedError) return errorResponse(400, "PROMPT_REJECTED", e.message);
    const auth = toHttpError(e);
    if (auth) return fail(auth.status, auth.code, redact(auth.message), auth.extra);
    if (e instanceof ConfigError) {
      log.error("Server configuration error", { message: redact(e.message.slice(0, 500)) });
      return fail(503, "CONFIG_ERROR", CONFIG_ERROR_MESSAGE);
    }

    log.error("Unhandled API error", {
      error: e instanceof Error ? e.name : "unknown",
      message: redact(e instanceof Error ? e.message.slice(0, 500) : String(e).slice(0, 500)),
    });
    return fail(500, "internal_error", "An unexpected error occurred.");
  });

  return app;
}
