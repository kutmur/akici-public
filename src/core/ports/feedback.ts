import type { FeedbackResponse } from "../../shared/contracts";
import type { FeedbackTag } from "../../shared/feedback";
import type { VoiceId } from "../../shared/voices";
import type { StoredQuotaKind } from "./job-store";

export interface FeedbackValue {
  rating: number;
  tags: FeedbackTag[];
  comment: string | null;
}

export interface FeedbackReportRow {
  jobId: string;
  slug: string;
  title: string | null;
  rating: number;
  tags: FeedbackTag[];
  comment: string | null;
  createdAt: string;
  updatedAt: string;
  promptVersion: string | null;
  llmModel: string | null;
  voice: VoiceId;
  usedFallback: boolean;
  quotaKind: StoredQuotaKind;
  raterIsOwner: boolean;
}

export interface FeedbackStore {
  upsert(jobId: string, userId: string, value: FeedbackValue): Promise<FeedbackResponse>;
  get(jobId: string, userId: string): Promise<FeedbackResponse | null>;
  reportRows(opts?: { since?: Date }): Promise<FeedbackReportRow[]>;
}
