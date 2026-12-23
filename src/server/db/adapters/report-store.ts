import { and, count, eq, exists, inArray, isNull, lte, sql } from "drizzle-orm";
import type { OpenReportRow, ReportReason, ReportStatus, ReportStore } from "../../../core/ports/reports";
import type { ModerationStatus, Visibility } from "../../../core/ports/job-store";
import { isSaneCursorAt } from "./job-store";
import type { Db } from "../client";
import { jobs, reports, users } from "../schema";

const MAX_DETAIL = 1000;
const MAX_PAGE = 50;
const REASONS: readonly string[] = ["spam", "wrong", "offensive", "privacy", "other"];

const MICRO_ISO = `YYYY-MM-DD"T"HH24:MI:SS.US"Z"`;

function visibilityOf(v: string): Visibility {
  return v === "unlisted" || v === "private" ? v : "public";
}
function moderationOf(v: string): ModerationStatus {
  return v === "passed" || v === "flagged" || v === "unavailable" ? v : "pending";
}
function reasonOf(v: string): ReportReason | undefined {
  return REASONS.includes(v) ? (v as ReportReason) : undefined;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function decodeCursor(c: string | undefined): { at: string; jobId: string } | undefined {
  if (!c) return undefined;
  const text = Buffer.from(c, "base64url").toString("utf8");
  const bar = text.indexOf("|");
  if (bar < 0) return undefined;
  const at = text.slice(0, bar);
  const jobId = text.slice(bar + 1);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(at) || !isSaneCursorAt(at) || !UUID_RE.test(jobId)) {
    return undefined;
  }
  return { at, jobId };
}

export class PgReportStore implements ReportStore {
  constructor(private readonly db: Db) {}

  async create(
    jobId: string,
    reporterId: string,
    reason: ReportReason,
    detail?: string,
  ): Promise<"created" | "duplicate"> {
    const trimmed = detail?.trim().slice(0, MAX_DETAIL);
    const rows = await this.db
      .insert(reports)
      .values({ jobId, reporterId, reason, detail: trimmed ? trimmed : null })
      .onConflictDoNothing({ target: [reports.jobId, reports.reporterId] })
      .returning({ id: reports.id });
    return rows.length > 0 ? "created" : "duplicate";
  }

  async listEligibleOpenReporters(jobId: string, opts: { createdBefore: Date }): Promise<string[]> {
    const owned = this.db
      .select({ one: sql`1` })
      .from(jobs)
      .where(and(eq(jobs.ownerId, users.id), eq(jobs.status, "ready"), isNull(jobs.deletedAt)));
    const rows = await this.db
      .selectDistinct({ reporterId: reports.reporterId })
      .from(reports)
      .innerJoin(users, eq(users.id, reports.reporterId))
      .where(
        and(
          eq(reports.jobId, jobId),
          eq(reports.status, "open"),
          isNull(users.bannedAt),
          lte(users.createdAt, opts.createdBefore),
          exists(owned),
        ),
      )
      .orderBy(reports.reporterId);
    return rows.map((r) => r.reporterId);
  }

  async privacyFlagged(jobIds: readonly string[]): Promise<string[]> {
    if (jobIds.length === 0) return [];
    const rows = await this.db
      .selectDistinct({ jobId: reports.jobId })
      .from(reports)
      .where(
        and(inArray(reports.jobId, [...jobIds]), eq(reports.reporterId, "system:pii"), eq(reports.status, "open")),
      );
    return rows.map((r) => r.jobId);
  }

  async listOpen(opts: {
    limit: number;
    cursor?: string;
  }): Promise<{ items: OpenReportRow[]; nextCursor: string | null }> {
    const n = Number.isFinite(opts.limit) ? Math.min(MAX_PAGE, Math.max(1, Math.trunc(opts.limit))) : 1;
    const cur = decodeCursor(opts.cursor);
    const latest = sql`max(${reports.createdAt})`;
    const latestText = sql<string>`to_char(max(${reports.createdAt}) at time zone 'UTC', ${MICRO_ISO}::text)`;
    const having = cur ? sql`(${latest}, ${reports.jobId}) < (${cur.at}::timestamptz, ${cur.jobId}::uuid)` : undefined;
    const rows = await this.db
      .select({
        jobId: reports.jobId,
        reportCount: count(),
        reasons: sql<
          string[]
        >`coalesce(array_agg(distinct ${reports.reason}) filter (where ${reports.reason} is not null), '{}')`,
        latestAt: latestText,
        slug: jobs.slug,
        title: jobs.title,
        visibility: jobs.visibility,
        moderationStatus: jobs.moderationStatus,
        ownerId: jobs.ownerId,
      })
      .from(reports)
      .innerJoin(jobs, eq(jobs.id, reports.jobId))
      .where(and(eq(reports.status, "open"), isNull(jobs.deletedAt)))
      .groupBy(reports.jobId, jobs.slug, jobs.title, jobs.visibility, jobs.moderationStatus, jobs.ownerId)
      .having(having)
      .orderBy(sql`max(${reports.createdAt}) desc`, sql`${reports.jobId} desc`)
      .limit(n + 1);
    const page = rows.slice(0, n);
    const last = page[page.length - 1];
    const items = page.map((r): OpenReportRow => {
      const reasons: ReportReason[] = [];
      for (const x of r.reasons) {
        const v = reasonOf(x);
        if (v) reasons.push(v);
      }
      return {
        jobId: r.jobId,
        reportCount: Number(r.reportCount),
        reasons,
        latestAt: new Date(r.latestAt).toISOString(),
        slug: r.slug,
        title: r.title,
        visibility: visibilityOf(r.visibility),
        moderationStatus: moderationOf(r.moderationStatus),
        ownerId: r.ownerId,
      };
    });
    const nextCursor =
      rows.length > n && last ? Buffer.from(`${last.latestAt}|${last.jobId}`, "utf8").toString("base64url") : null;
    return { items, nextCursor };
  }

  async resolve(
    target: { reportIds: number[] } | { jobId: string },
    status: Exclude<ReportStatus, "open">,
    by: string,
  ): Promise<number> {
    if ("reportIds" in target && target.reportIds.length === 0) return 0;
    const scope = "reportIds" in target ? inArray(reports.id, target.reportIds) : eq(reports.jobId, target.jobId);
    const rows = await this.db
      .update(reports)
      .set({ status, resolvedAt: new Date(), resolvedBy: by })
      .where(and(scope, eq(reports.status, "open")))
      .returning({ id: reports.id });
    return rows.length;
  }
}
