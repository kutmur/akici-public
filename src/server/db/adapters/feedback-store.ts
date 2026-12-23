import { and, asc, desc, eq, gte, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { FeedbackReportRow, FeedbackStore, FeedbackValue } from "../../../core/ports/feedback";
import type { StoredQuotaKind } from "../../../core/ports/job-store";
import type { FeedbackResponse } from "../../../shared/contracts";
import { FEEDBACK_TAGS, type FeedbackTag } from "../../../shared/feedback";
import { DEFAULT_VOICE, isVoiceId } from "../../../shared/voices";
import type { Db } from "../client";
import { feedback, jobs } from "../schema";

function tagsOf(v: string[] | null): FeedbackTag[] {
  const out: FeedbackTag[] = [];
  for (const t of v ?? []) {
    const known = FEEDBACK_TAGS.find((x) => x === t);
    if (known) out.push(known);
  }
  return out;
}

function quotaOf(v: string): StoredQuotaKind {
  return v === "cache" ? v : "system";
}

interface FeedbackRow {
  rating: number;
  tags: string[] | null;
  comment: string | null;
  updatedAt: Date;
}

function toResponse(r: FeedbackRow): FeedbackResponse {
  return { rating: r.rating, tags: tagsOf(r.tags), comment: r.comment, updatedAt: r.updatedAt.toISOString() };
}

export class PgFeedbackStore implements FeedbackStore {
  constructor(private readonly db: Db) {}

  async upsert(jobId: string, userId: string, value: FeedbackValue): Promise<FeedbackResponse> {
    const set = { rating: value.rating, tags: value.tags, comment: value.comment };
    const rows = await this.db
      .insert(feedback)
      .values({ jobId, ownerId: userId, ...set })
      .onConflictDoUpdate({ target: [feedback.jobId, feedback.ownerId], set: { ...set, updatedAt: sql`now()` } })
      .returning({
        rating: feedback.rating,
        tags: feedback.tags,
        comment: feedback.comment,
        updatedAt: feedback.updatedAt,
      });
    const row = rows[0];
    if (!row) throw new Error("feedback upsert returned no row");
    return toResponse(row);
  }

  async get(jobId: string, userId: string): Promise<FeedbackResponse | null> {
    const rows = await this.db
      .select({
        rating: feedback.rating,
        tags: feedback.tags,
        comment: feedback.comment,
        updatedAt: feedback.updatedAt,
      })
      .from(feedback)
      .where(and(eq(feedback.jobId, jobId), eq(feedback.ownerId, userId)))
      .limit(1);
    const row = rows[0];
    return row ? toResponse(row) : null;
  }

  async reportRows(opts: { since?: Date } = {}): Promise<FeedbackReportRow[]> {
    const src = alias(jobs, "src");
    const rows = await this.db
      .select({
        jobId: feedback.jobId,
        slug: jobs.slug,
        title: jobs.title,
        rating: feedback.rating,
        tags: feedback.tags,
        comment: feedback.comment,
        createdAt: feedback.createdAt,
        updatedAt: feedback.updatedAt,
        promptVersion: jobs.promptVersion,
        llmModel: sql<string | null>`coalesce(${jobs.llmModel}, ${src.llmModel})`,
        voice: jobs.voice,
        usedFallback: jobs.usedFallback,
        quotaKind: jobs.quotaKind,
        raterIsOwner: sql<boolean>`${feedback.ownerId} = ${jobs.ownerId}`,
      })
      .from(feedback)
      .innerJoin(jobs, eq(jobs.id, feedback.jobId))
      .leftJoin(src, eq(src.id, jobs.cacheSourceJobId))
      .where(and(isNull(jobs.deletedAt), opts.since ? gte(feedback.updatedAt, opts.since) : undefined))
      .orderBy(asc(feedback.rating), desc(feedback.updatedAt));
    return rows.map((r): FeedbackReportRow => ({
      jobId: r.jobId,
      slug: r.slug,
      title: r.title,
      rating: r.rating,
      tags: tagsOf(r.tags),
      comment: r.comment,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
      promptVersion: r.promptVersion,
      llmModel: r.llmModel,
      voice: isVoiceId(r.voice) ? r.voice : DEFAULT_VOICE,
      usedFallback: r.usedFallback,
      quotaKind: quotaOf(r.quotaKind),
      raterIsOwner: r.raterIsOwner === true,
    }));
  }
}
