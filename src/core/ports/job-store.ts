import type { Job, JobCost } from "../ports";
import type { VoiceId } from "../../shared/voices";
import type { AuditEntryInput } from "./audit";

export type StoredQuotaKind = "system" | "cache";
export type ModerationStatus = "pending" | "passed" | "flagged" | "unavailable";
export type Visibility = "public" | "unlisted" | "private";
export type StoredVoice = VoiceId;

export const SLUG_LEN = 12;

export class CacheSourceDeletedError extends Error {
  override readonly name = "CacheSourceDeletedError";
  constructor() {
    super("The cache source has been deleted.");
  }
}

export const SLUG_MIN_LEN = 9;

export function isSlug(s: string): boolean {
  return /^[A-Za-z0-9]{9,12}$/.test(s);
}

export function cleanSearchText(s: string, max: number): string {
  return (
    s
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f]/g, "")
      .trim()
      .slice(0, max)
  );
}

export interface StoredJob extends Job {
  quotaKind: StoredQuotaKind;
  ownerId: string | null;
  title?: string;
  durationS?: number;
  cost?: JobCost;
  artifactPrefix?: string;
  promptNormHash?: string;
  slug: string;
  visibility: Visibility;
  voice: string;
  moderationStatus: ModerationStatus;

  deletedAt: string | null;
  cacheSourceJobId: string | null;
  hasUploads: boolean;
  promptVersion: string;
  requestedModel?: string;
  legacyByok?: boolean;
}

export interface JobInsertMeta {
  quotaKind: StoredQuotaKind;
  ownerId?: string | null;
  moderationStatus?: ModerationStatus;
  visibility?: Visibility;
  voice?: string;
  hasUploads?: boolean;
  cacheSourceJobId?: string | null;
  promptVersion?: string;
  requestedModel?: string;
}

export interface SoftDeleteOpts {
  audit?: AuditEntryInput;
}

export interface PageOpts {
  cursor?: string;
  limit: number;
}
export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export type JobStorePatch = Partial<Job> & {
  cost?: JobCost;
  title?: string;
  durationS?: number;
  artifactPrefix?: string;
  promptVersion?: string;
};

export interface JobStore {
  insert(job: Job, meta: JobInsertMeta): Promise<void>;
  update(id: string, patch: JobStorePatch): Promise<void>;
  get(id: string): Promise<StoredJob | null>;

  heartbeat(ids: readonly string[], at?: Date): Promise<number>;

  claimedElsewhere(ids: readonly string[]): Promise<string[]>;

  claimInterrupted(id: string, staleBefore: Date, message?: string): Promise<boolean>;

  claimQueued(id: string, staleBefore: Date): Promise<boolean>;

  listNonTerminal(): Promise<StoredJob[]>;
  listReady(opts: { limit: number }): Promise<StoredJob[]>;
  findReadyByPromptHash(hash: string, promptVersion: string, voice: string): Promise<StoredJob | null>;
  getBySlug(slug: string): Promise<StoredJob | null>;

  listPublic(opts: { cursor?: string; q?: string; limit: number }): Promise<Page<StoredJob>>;

  listMine(ownerId: string, opts: PageOpts): Promise<Page<StoredJob>>;

  findCacheSource(hash: string, promptVersion: string): Promise<StoredJob | null>;

  softDelete(id: string, ownerId: string, opts?: SoftDeleteOpts): Promise<boolean>;

  softDeleteAny(id: string, opts?: SoftDeleteOpts): Promise<boolean>;

  softDeleteCopies(sourceId: string): Promise<string[]>;

  setVisibility(
    id: string,
    visibility: Visibility,
    opts?: { onlyIf?: Visibility; onlyUnreviewed?: boolean },
  ): Promise<boolean>;

  markAdminReviewed(id: string, at: Date): Promise<boolean>;

  markStoragePurged(id: string): Promise<boolean>;

  setModeration(
    id: string,
    status: ModerationStatus,
    checkedAt: Date,
    opts?: { onlyIf?: readonly ModerationStatus[]; onlyAt?: Date },
  ): Promise<boolean>;

  unlistCopies(sourceId: string): Promise<number>;

  listCopyIds(sourceId: string): Promise<string[]>;

  listForModerationSweep(limit: number): Promise<StoredJob[]>;

  listPublicIdsByOwner(ownerId: string): Promise<string[]>;

  listForReconcile(opts: { after?: string; limit: number }): Promise<StoredJob[]>;

  countToday(opts: { ownerId?: string | null; quotaKind: StoredQuotaKind; day: string }): Promise<number>;
}
