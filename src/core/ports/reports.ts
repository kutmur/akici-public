import type { ModerationStatus, Visibility } from "./job-store";

export type ReportReason = "spam" | "wrong" | "offensive" | "privacy" | "other";
export type ReportStatus = "open" | "resolved" | "dismissed";

export interface OpenReportGroup {
  jobId: string;
  reportCount: number;
  reasons: ReportReason[];
  latestAt: string;
}

export interface OpenReportRow extends OpenReportGroup {
  slug: string;
  title: string | null;
  visibility: Visibility;
  moderationStatus: ModerationStatus;
  ownerId: string | null;
}

export interface ReportStore {
  create(jobId: string, reporterId: string, reason: ReportReason, detail?: string): Promise<"created" | "duplicate">;

  listEligibleOpenReporters(jobId: string, opts: { createdBefore: Date }): Promise<string[]>;

  privacyFlagged(jobIds: readonly string[]): Promise<string[]>;

  listOpen(opts: { limit: number; cursor?: string }): Promise<{ items: OpenReportRow[]; nextCursor: string | null }>;

  resolve(
    target: { reportIds: number[] } | { jobId: string },
    status: "resolved" | "dismissed",
    by: string,
  ): Promise<number>;
}
