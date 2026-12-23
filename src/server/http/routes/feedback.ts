import { Hono, type MiddlewareHandler } from "hono";
import { RateLimitedError } from "../../../core/errors";
import type { Logger } from "../../../core/ports";
import type { RateLimiter } from "../../../core/ports/abuse";
import type { FeedbackStore } from "../../../core/ports/feedback";
import { isSlug, type JobStore, type StoredJob } from "../../../core/ports/job-store";
import type { UserRecord } from "../../../core/ports/users";
import type { FeedbackResponse, MyFeedbackResponse } from "../../../shared/contracts";
import { validateFeedback } from "../../../shared/feedback";
import type { AppEnv } from "../env";
import { isPublicItem } from "../og";
import { HttpError, jsonResponse } from "../util";
import { readJsonObject } from "./account";

export interface FeedbackRoutesDeps {
  jobStore: Pick<JobStore, "getBySlug">;
  feedback: Pick<FeedbackStore, "upsert" | "get">;
  assertEligible: (user: UserRecord) => void;
  feedbackLimiter: RateLimiter;
  requireUser: MiddlewareHandler<AppEnv>;
  logger: Logger;
}

const notFound = (): HttpError => new HttpError(404, "NOT_FOUND", "Explainer not found.");

export function createFeedbackRoutes(deps: FeedbackRoutesDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  async function viewable(slug: string, viewerId: string): Promise<StoredJob> {
    const job = isSlug(slug) ? await deps.jobStore.getBySlug(slug) : null;
    if (!job || job.deletedAt !== null) throw notFound();
    if (!isPublicItem(job) && !(job.ownerId === viewerId && job.status === "ready")) throw notFound();
    return job;
  }

  app.get("/api/a/:slug/feedback", deps.requireUser, async (c) => {
    const user = c.var.user;
    if (!user) throw new HttpError(401, "UNAUTHENTICATED", "Sign in to continue.");
    const job = await viewable(c.req.param("slug"), user.id);
    const body: MyFeedbackResponse = { feedback: await deps.feedback.get(job.id, user.id) };
    return jsonResponse(200, body);
  });

  app.put("/api/a/:slug/feedback", deps.requireUser, async (c) => {
    const slug = c.req.param("slug");
    if (!isSlug(slug)) throw notFound();
    const user = c.var.user;
    if (!user) throw new HttpError(401, "UNAUTHENTICATED", "Sign in to continue.");
    deps.assertEligible(user);
    const hit = deps.feedbackLimiter.hit(user.id);
    if (!hit.allowed) throw new RateLimitedError(hit.retryAfterSec);
    const body = await readJsonObject(c.req.raw);
    const parsed = validateFeedback(body);
    if (!parsed.ok) throw new HttpError(400, "INVALID_INPUT", parsed.error);
    const job = await viewable(slug, user.id);
    const saved: FeedbackResponse = await deps.feedback.upsert(job.id, user.id, {
      rating: parsed.value.rating,
      tags: parsed.value.tags ?? [],
      comment: parsed.value.comment ?? null,
    });
    deps.logger.info("feedback.saved", { slug: job.slug, rating: saved.rating });
    return jsonResponse(200, saved);
  });

  return app;
}
