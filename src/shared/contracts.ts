import type { FeedbackTag } from "./feedback";
import type { VoiceId } from "./voices";

export type JobLanguage = "auto" | "tr" | "en";

export interface CreateJobRequest {
  prompt: string;
  language: JobLanguage;
  voice?: VoiceId;

  forceNew?: boolean;
  model?: string;
}

export interface LlmModelOption {
  id: string;
  provider: "gemini" | "evren";
  label: string;
  lab: string;
  logo: string;
  available: boolean;
  speed?: "fast" | "medium" | "slow";
  etaSeconds?: [number, number];
}

export interface LlmModelsInfo {
  models: LlmModelOption[];
  defaultModel: string | null;
  geminiAvailable: boolean;
}

export interface CreateJobResponse {
  job?: unknown;
  balance?: number;

  cached?: boolean;

  cacheMode?: "hit" | "voice";
  slug?: string;
}

export type JobSnapshotStatus =
  "queued" | "llm" | "validating" | "tts" | "assembling" | "verifying" | "ready" | "failed";

export interface JobSnapshot {
  id: string;
  status: JobSnapshotStatus;
  slug?: string;
}

export interface JobResponse {
  job: JobSnapshot;
}

export interface JobArtifactsResponse {
  explainerUrl: string;
  manifestUrl: string | null;
  title?: string;
}

export interface JobQueueFields {
  queuePosition?: number;
}

export interface CancelJobResponse {
  job: unknown;
}

export interface CreditsResponse {
  balance: number;

  capacityLeft?: boolean;
}

export const AUTH_HEADER = "authorization";
export const TURNSTILE_HEADER = "x-turnstile-token";

export interface MeResponse {
  user: {
    id: string;
    email: string | null;
    role: "user" | "admin";
    termsAccepted: boolean;
    banned: boolean;
  } | null;
  needsSignIn: boolean;
  needsTerms: boolean;
  quota: { balance: number; daily: number; resetsAt: string } | null;
  capacityLeft: boolean;
  llm: LlmModelsInfo;
  termsVersion: string;
}

export interface PublicConfigResponse {
  clerkPublishableKey: string | null;
  turnstileSiteKey: string | null;
  fakeAuth: boolean;
  termsVersion: string;
  sentry: { dsn: string; environment: string; release: string } | null;
  analytics: boolean;
}

export interface AcceptTermsRequest {
  version: string;
  termsAccepted: boolean;
  crossBorderConsent: boolean;
  adult: boolean;
}

export type ApiErrorCode =
  | "INSUFFICIENT_CREDITS"
  | "INVALID_INPUT"
  | "INVALID_MODEL"
  | "PROMPT_REJECTED"
  | "CAPACITY_EXHAUSTED"
  | "GEMINI_CAPACITY_REACHED"
  | "PROVIDER_UNAVAILABLE"
  | "SERVICE_BUSY"
  | "QUOTA_EXCEEDED"
  | "RATE_LIMITED"
  | "UNAUTHENTICATED"
  | "BANNED"
  | "TERMS_REQUIRED"
  | "TURNSTILE_FAILED"
  | "MODERATION_UNAVAILABLE"
  | "EMAIL_UNVERIFIED"
  | "EMAIL_DISPOSABLE"
  | "AUTH_UNAVAILABLE"
  | "FORBIDDEN"
  | "CSRF_REJECTED"
  | "NOT_CANCELLABLE"
  | "NOT_FOUND"
  | "ALREADY_REPORTED"
  | "JOB_NOT_DELETABLE"
  | "JOB_PRIVATE"
  | "INTERRUPTED"
  | "JOB_IN_PROGRESS"
  | "QUEUE_FULL"
  | "QUEUE_CLOSED"
  | "TURNSTILE_UNAVAILABLE"
  | "CONFIG_ERROR"
  | "CONSENT_REQUIRED"
  | "METHOD_NOT_ALLOWED"
  | "NOT_READY"
  | "PAYLOAD_TOO_LARGE"
  | "CLIENT_CLOSED"
  | "internal_error";

export interface ApiError {
  error: { code: ApiErrorCode | string; message: string };
}

export type GalleryVoice = VoiceId;
export type JobVisibility = "public" | "unlisted" | "private";
export type JobModerationStatus = "pending" | "passed" | "flagged" | "unavailable";

export interface GalleryItem {
  slug: string;
  title: string;
  durationS: number | null;
  voice: GalleryVoice;
  createdAt: string;
}

export interface GalleryResponse {
  items: GalleryItem[];
  nextCursor: string | null;
}

export interface ExplainerListItem {
  slug: string;
  title: string;
  createdAt: number;
  durationS: number;
}

export interface ExplainerListResponse {
  anlatimlar: ExplainerListItem[];
}

export interface ExplainerResponse {
  slug: string;
  title: string;
  durationS: number | null;
  voice: GalleryVoice;
  createdAt: string;
  visibility: JobVisibility;
  isOwner: boolean;
  explainerUrl: string;
  manifestUrl: string | null;
}

export interface MineItem {
  id: string;
  slug: string;
  title: string | null;
  status: string;
  visibility: JobVisibility;
  moderationStatus: JobModerationStatus;
  moderationReason?: "pii";
  createdAt: string;
  durationS: number | null;
  voice: VoiceId;
}

export interface FeedbackRequest {
  rating: number;
  tags?: FeedbackTag[];
  comment?: string | null;
}

export interface FeedbackResponse {
  rating: number;
  tags: FeedbackTag[];
  comment: string | null;
  updatedAt: string;
}

export interface MyFeedbackResponse {
  feedback: FeedbackResponse | null;
}

export interface MineResponse {
  items: MineItem[];
  nextCursor: string | null;
}

export type ReportReasonCode = "spam" | "wrong" | "offensive" | "privacy" | "other";

export interface ReportRequest {
  reason: ReportReasonCode;
  detail?: string;
}

export interface AdminReportItem {
  jobSlug: string;
  jobTitle: string | null;
  reportCount: number;
  reasons: string[];
  latestAt: string;
  visibility: JobVisibility;
  moderationStatus: JobModerationStatus;
  ownerId: string | null;
}

export interface AdminAuditItem {
  id: number;
  at: string;
  actorId: string;
  action: string;
  targetType: string;
  targetId: string;
  meta: Record<string, unknown>;
}

export interface AdminAuditResponse {
  items: AdminAuditItem[];
  nextCursor: string | null;
}

export interface AdminUserItem {
  id: string;
  email: string | null;
  createdAt: string;
  bannedAt: string | null;
  balance: number;
}

export interface EvrenQuotaSnapshot {
  fetchedAt: string;
  level?: string;
  windowCapTokens?: number;
  windowUsedTokens?: number;
  windowMinutes?: number;
  windowResetAt?: string;
  dailyLimitTokens?: number;
  dailyUsedTokens?: number;
  dailyRemainingTokens?: number;
  dailyResetAt?: string;
  concurrentRequests?: number;
  concurrencyLimit?: number;
}

export interface AdminEvrenQuotaResponse {
  configured: boolean;
  quota: EvrenQuotaSnapshot | null;
}

export interface AdminUsersResponse {
  items: AdminUserItem[];
  nextCursor: string | null;
}

export interface GrantCreditsRequest {
  add: number;
}

export interface GrantCreditsResponse {
  before: number;
  after: number;
}

export interface AdminReportsResponse {
  items: AdminReportItem[];
  nextCursor: string | null;
}
