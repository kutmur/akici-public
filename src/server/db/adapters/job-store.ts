import { randomBytes } from "node:crypto";
import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  notInArray,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { promptHash, PROMPT_VERSION } from "../../../core/prompt-hash";
import type {
  BaseLang,
  Job,
  JobCost,
  JobProgress,
  JobStatus,
  LlmProviderId,
  Logger,
  TtsProviderId,
} from "../../../core/ports";
import type {
  JobInsertMeta,
  JobStorePatch,
  JobStore,
  ModerationStatus,
  Page,
  PageOpts,
  SoftDeleteOpts,
  StoredJob,
  StoredQuotaKind,
  Visibility,
} from "../../../core/ports/job-store";
import { CacheSourceDeletedError, cleanSearchText, SLUG_LEN } from "../../../core/ports/job-store";
import type { Db } from "../client";
import type { PgUpdateSetSource } from "drizzle-orm/pg-core";
import { auditLog, jobs } from "../schema";
import { auditRow } from "./audit-log";

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const SLUG_ATTEMPTS = 8;
const ISTANBUL_OFFSET_MS = 3 * 3600_000;
const DAY_MS = 86_400_000;

export { promptHash };

export function newSlug(len = SLUG_LEN): string {
  let out = "";
  while (out.length < len) {
    for (const b of randomBytes(len * 2)) {
      if (b < 248 && out.length < len) out += BASE62[b % 62];
    }
  }
  return out;
}

export function isUniqueViolation(e: unknown): boolean {
  let cur: unknown = e;
  for (let i = 0; i < 4 && typeof cur === "object" && cur !== null; i++) {
    if ("code" in cur && cur.code === "23505") return true;
    cur = "cause" in cur ? cur.cause : undefined;
  }
  return false;
}

export function istanbulDayRange(day: string): { start: Date; end: Date } {
  const ms = Date.parse(`${day}T00:00:00Z`);
  if (!Number.isFinite(ms)) throw new Error(`Invalid day: ${day}`);
  const start = ms - ISTANBUL_OFFSET_MS;
  return { start: new Date(start), end: new Date(start + DAY_MS) };
}

const num = (v: string | number | null): number => (v == null ? 0 : Number(v));
const LLM_IDS: readonly string[] = ["gemini", "evren", "fake"];
const TTS_IDS: readonly string[] = ["evren", "azure", "fake"];
const STAGES: readonly string[] = ["llm", "validating", "tts", "assembling", "verifying"];

function llmId(v: string | null): LlmProviderId | undefined {
  return v !== null && LLM_IDS.includes(v) ? (v as LlmProviderId) : undefined;
}
function ttsId(v: string | null): TtsProviderId | undefined {
  return v !== null && TTS_IDS.includes(v) ? (v as TtsProviderId) : undefined;
}
function lang(v: string | null): "auto" | BaseLang {
  return v === "tr" || v === "en" ? v : "auto";
}
function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function progressOf(v: unknown): JobProgress | undefined {
  if (!isRecord(v) || typeof v.stage !== "string" || !STAGES.includes(v.stage)) return undefined;
  return v as unknown as JobProgress;
}
function errorOf(v: unknown): Job["error"] {
  if (!isRecord(v) || typeof v.code !== "string" || typeof v.message !== "string") return undefined;
  if (typeof v.stage !== "string" || !STAGES.includes(v.stage)) return undefined;
  return v as unknown as Job["error"];
}

function visibilityOf(v: string): Visibility {
  return v === "unlisted" || v === "private" ? v : "public";
}
function moderationOf(v: string): ModerationStatus {
  return v === "passed" || v === "flagged" || v === "unavailable" ? v : "pending";
}

type Row = typeof jobs.$inferSelect;

function toStored(r: Row): StoredJob {
  const hasCost =
    r.llmProvider !== null ||
    r.ttsProvider !== null ||
    r.tokensIn > 0 ||
    r.tokensOut > 0 ||
    num(r.costUsd) > 0 ||
    num(r.costCr) > 0 ||
    r.ttsSeconds > 0;
  const cost: JobCost | undefined = hasCost
    ? {
        llmProvider: llmId(r.llmProvider),
        llmModel: r.llmModel ?? undefined,
        ttsProvider: ttsId(r.ttsProvider),
        usedFallback: r.usedFallback,
        inputTok: r.tokensIn,
        outputTok: r.tokensOut,
        cachedTok: 0,
        thoughtTok: 0,
        costUsd: num(r.costUsd),
        costCr: num(r.costCr),
        ttsSeconds: r.ttsSeconds,
        attempts: [],
      }
    : undefined;
  return {
    id: r.id,
    input: { prompt: r.prompt, language: lang(r.language) },
    status: r.status as JobStatus,
    progress: progressOf(r.stageDetail),
    createdAt: r.createdAt.getTime(),
    updatedAt: r.updatedAt.getTime(),
    error: errorOf(r.error),
    quotaKind: r.quotaKind === "cache" ? "cache" : "system",
    ...(r.quotaKind === "byok" ? { legacyByok: true } : {}),
    ownerId: r.ownerId,
    title: r.title ?? undefined,
    durationS: r.durationS ?? undefined,
    cost,
    artifactPrefix: r.artifactPrefix ?? undefined,
    promptNormHash: r.promptNormHash ?? undefined,
    slug: r.slug,
    visibility: visibilityOf(r.visibility),
    voice: r.voice,
    moderationStatus: moderationOf(r.moderationStatus),
    deletedAt: r.deletedAt ? r.deletedAt.toISOString() : null,
    cacheSourceJobId: r.cacheSourceJobId,
    hasUploads: r.hasUploads,
    promptVersion: r.promptVersion,
    ...(r.requestedModel ? { requestedModel: r.requestedModel } : {}),
  };
}

function costColumns(c: JobCost): Partial<typeof jobs.$inferInsert> {
  return {
    llmProvider: c.llmProvider ?? null,
    llmModel: c.llmModel ?? null,
    ttsProvider: c.ttsProvider ?? null,
    usedFallback: c.usedFallback,
    tokensIn: Math.round(c.inputTok),
    tokensOut: Math.round(c.outputTok),
    costUsd: String(c.costUsd),
    costCr: String(c.costCr),
    ttsSeconds: c.ttsSeconds,
  };
}

const isTerminal = (s: JobStatus): boolean => s === "ready" || s === "failed";

const RUNNING_STATUSES = ["llm", "validating", "tts", "assembling", "verifying"];
const INTERRUPTED_MESSAGE = "The server restarted while this job was running.";

const MAX_PAGE = 50;
const MAX_Q_LEN = 100;

function clampLimit(n: number): number {
  return Number.isFinite(n) ? Math.min(MAX_PAGE, Math.max(1, Math.trunc(n))) : 1;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MICRO_ISO = `YYYY-MM-DD"T"HH24:MI:SS.US"Z"`;
const CURSOR_AT_RE = /^(\d{4})-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/;
const CURSOR_MIN_YEAR = 2000;
const CURSOR_MAX_YEAR = 2100;

export function isSaneCursorAt(at: string): boolean {
  const m = CURSOR_AT_RE.exec(at);
  if (!m) return false;
  const year = Number(m[1]);
  if (year < CURSOR_MIN_YEAR || year > CURSOR_MAX_YEAR) return false;
  return !Number.isNaN(Date.parse(at));
}

function encodeCursor(r: { cursorAt: string; id: string }): string {
  return Buffer.from(`${r.cursorAt}|${r.id}`, "utf8").toString("base64url");
}

function decodeCursor(c: string | undefined): { at: string; id: string } | undefined {
  if (!c) return undefined;
  const text = Buffer.from(c, "base64url").toString("utf8");
  const bar = text.indexOf("|");
  if (bar < 0) return undefined;
  const at = text.slice(0, bar);
  const id = text.slice(bar + 1);
  if (!isSaneCursorAt(at) || !UUID_RE.test(id)) return undefined;
  return { at, id };
}

function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (m) => `\\${m}`);
}

function resultRows(res: unknown): unknown[] {
  if (Array.isArray(res)) return res;
  if (isRecord(res) && Array.isArray(res.rows)) return res.rows;
  return [];
}

const lastSeen = sql<Date>`greatest(${jobs.heartbeatAt}, ${jobs.updatedAt})`;

export class PgJobStore implements JobStore {
  constructor(
    private readonly db: Db,
    private readonly logger?: Logger,
  ) {}

  async insert(job: Job, meta: JobInsertMeta): Promise<void> {
    const created = new Date(job.createdAt);
    const updated = new Date(job.updatedAt);
    const hasUploads = meta.hasUploads ?? false;
    let last: unknown;
    const sourceId = meta.cacheSourceJobId ?? null;
    for (let i = 0; i < SLUG_ATTEMPTS; i++) {
      try {
        await this.db.transaction(async (tx) => {
          if (sourceId !== null) {
            const live = await tx
              .select({ id: jobs.id })
              .from(jobs)
              .where(and(eq(jobs.id, sourceId), isNull(jobs.deletedAt)))
              .for("share");
            if (live.length === 0) throw new CacheSourceDeletedError();
          }
          await tx.insert(jobs).values({
            id: job.id,
            slug: newSlug(),
            ownerId: meta.ownerId ?? null,
            status: job.status,
            stageDetail: job.progress ?? null,
            errorCode: job.error?.code ?? null,
            error: job.error ?? null,
            createdAt: created,
            updatedAt: updated,
            heartbeatAt: isTerminal(job.status) ? null : updated,
            startedAt: job.status === "queued" ? null : updated,
            finishedAt: isTerminal(job.status) ? updated : null,
            prompt: job.input.prompt,
            language: job.input.language,
            promptNormHash: promptHash(job.input.prompt),
            quotaKind: meta.quotaKind,
            moderationStatus: meta.moderationStatus ?? "pending",

            visibility: hasUploads ? "private" : (meta.visibility ?? "public"),
            voice: meta.voice ?? "ece",
            hasUploads,
            cacheSourceJobId: sourceId,
            promptVersion: meta.promptVersion ?? PROMPT_VERSION,
            requestedModel: meta.requestedModel ?? null,
          });
        });
        return;
      } catch (e) {
        if (!isUniqueViolation(e)) throw e;
        last = e;
      }
    }
    throw last;
  }

  async update(id: string, patch: JobStorePatch): Promise<void> {
    const at = new Date(patch.updatedAt ?? Date.now());
    const set: PgUpdateSetSource<typeof jobs> = { updatedAt: at };
    if (patch.status !== undefined) {
      set.status = patch.status;
      if (patch.status !== "queued") set.startedAt = sql`coalesce(${jobs.startedAt}, ${at.toISOString()}::timestamptz)`;
      if (isTerminal(patch.status)) set.finishedAt = at;
    }
    if ("progress" in patch) set.stageDetail = patch.progress ?? null;
    if ("error" in patch) {
      set.error = patch.error ?? null;
      set.errorCode = patch.error?.code ?? null;
    }
    if (patch.title !== undefined) set.title = patch.title;
    if (patch.durationS !== undefined) set.durationS = patch.durationS;
    if (patch.artifactPrefix !== undefined) set.artifactPrefix = patch.artifactPrefix;
    if (patch.promptVersion !== undefined) set.promptVersion = patch.promptVersion;
    if (patch.cost) Object.assign(set, costColumns(patch.cost));
    const rows = await this.db
      .update(jobs)
      .set(set)
      .where(and(eq(jobs.id, id), notInArray(jobs.status, ["ready", "failed"])))
      .returning({ id: jobs.id });
    if (rows.length > 0) return;
    const current = await this.db.select({ status: jobs.status }).from(jobs).where(eq(jobs.id, id)).limit(1);
    if (current[0] && isTerminal(current[0].status as JobStatus)) {
      this.logger?.warn("job.persist_ignored_terminal", {
        jobId: id,
        rowStatus: current[0].status,
        patchStatus: patch.status ?? "none",
      });
    }
  }

  async heartbeat(ids: readonly string[], at: Date = new Date()): Promise<number> {
    if (ids.length === 0) return 0;
    const rows = await this.db
      .update(jobs)
      .set({ heartbeatAt: at })
      .where(and(inArray(jobs.id, [...ids]), notInArray(jobs.status, ["ready", "failed"])))
      .returning({ id: jobs.id });
    return rows.length;
  }

  async claimedElsewhere(ids: readonly string[]): Promise<string[]> {
    if (ids.length === 0) return [];
    const rows = await this.db
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(inArray(jobs.id, [...ids]), eq(jobs.status, "failed"), eq(jobs.errorCode, "INTERRUPTED")));
    return rows.map((r) => r.id);
  }

  async claimInterrupted(id: string, staleBefore: Date, message: string = INTERRUPTED_MESSAGE): Promise<boolean> {
    const now = new Date();

    const rows = await this.db
      .update(jobs)
      .set({
        status: "failed",
        stageDetail: null,
        errorCode: "INTERRUPTED",
        error: sql`jsonb_build_object('stage', ${jobs.status}, 'code', 'INTERRUPTED', 'message', ${message}::text)`,
        updatedAt: now,
        finishedAt: now,
      })
      .where(and(eq(jobs.id, id), inArray(jobs.status, RUNNING_STATUSES), lte(lastSeen, staleBefore)))
      .returning({ id: jobs.id });
    return rows.length > 0;
  }

  async claimQueued(id: string, staleBefore: Date): Promise<boolean> {
    const rows = await this.db
      .update(jobs)
      .set({ updatedAt: new Date() })
      .where(and(eq(jobs.id, id), eq(jobs.status, "queued"), lte(lastSeen, staleBefore)))
      .returning({ id: jobs.id });
    return rows.length > 0;
  }

  async get(id: string): Promise<StoredJob | null> {
    const rows = await this.db.select().from(jobs).where(eq(jobs.id, id)).limit(1);
    return rows[0] ? toStored(rows[0]) : null;
  }

  async listNonTerminal(): Promise<StoredJob[]> {
    const rows = await this.db
      .select()
      .from(jobs)
      .where(notInArray(jobs.status, ["ready", "failed"]))
      .orderBy(jobs.createdAt);
    return rows.map(toStored);
  }

  async listReady(opts: { limit: number }): Promise<StoredJob[]> {
    const rows = await this.db
      .select()
      .from(jobs)
      .where(
        and(
          eq(jobs.status, "ready"),
          eq(jobs.visibility, "public"),
          eq(jobs.moderationStatus, "passed"),
          isNull(jobs.deletedAt),
        ),
      )
      .orderBy(desc(jobs.createdAt))
      .limit(opts.limit);
    return rows.map(toStored);
  }

  async findReadyByPromptHash(hash: string, promptVersion: string, voice: string): Promise<StoredJob | null> {
    const rows = await this.db
      .select()
      .from(jobs)
      .where(
        and(
          eq(jobs.promptNormHash, hash),
          eq(jobs.promptVersion, promptVersion),
          eq(jobs.voice, voice),
          eq(jobs.visibility, "public"),
          eq(jobs.moderationStatus, "passed"),
          eq(jobs.status, "ready"),
          isNull(jobs.deletedAt),
        ),
      )
      .orderBy(desc(jobs.createdAt))
      .limit(1);
    return rows[0] ? toStored(rows[0]) : null;
  }

  async getBySlug(slug: string): Promise<StoredJob | null> {
    const rows = await this.db.select().from(jobs).where(eq(jobs.slug, slug)).limit(1);
    return rows[0] ? toStored(rows[0]) : null;
  }

  private async page(where: SQL | undefined, cursor: string | undefined, limit: number): Promise<Page<StoredJob>> {
    const n = clampLimit(limit);
    const cur = decodeCursor(cursor);
    const after = cur ? sql`(${jobs.createdAt}, ${jobs.id}) < (${cur.at}::timestamptz, ${cur.id}::uuid)` : undefined;
    const rows = await this.db
      .select({
        ...getTableColumns(jobs),
        cursorAt: sql<string>`to_char(${jobs.createdAt} at time zone 'UTC', ${MICRO_ISO}::text)`,
      })
      .from(jobs)
      .where(and(where, after))
      .orderBy(desc(jobs.createdAt), desc(jobs.id))
      .limit(n + 1);
    const items = rows.slice(0, n);
    const last = items[items.length - 1];
    return { items: items.map(toStored), nextCursor: rows.length > n && last ? encodeCursor(last) : null };
  }

  async listPublic(opts: { cursor?: string; q?: string; limit: number }): Promise<Page<StoredJob>> {
    const q = opts.q === undefined ? "" : cleanSearchText(opts.q, MAX_Q_LEN);
    const match = q ? sql`${jobs.title} ilike ${`%${escapeLike(q)}%`}` : undefined;
    return this.page(
      and(
        eq(jobs.status, "ready"),
        eq(jobs.visibility, "public"),
        eq(jobs.moderationStatus, "passed"),
        isNull(jobs.deletedAt),
        match,
      ),
      opts.cursor,
      opts.limit,
    );
  }

  listMine(ownerId: string, opts: PageOpts): Promise<Page<StoredJob>> {
    return this.page(and(eq(jobs.ownerId, ownerId), isNull(jobs.deletedAt)), opts.cursor, opts.limit);
  }

  async findCacheSource(hash: string, promptVersion: string): Promise<StoredJob | null> {
    const rows = await this.db
      .select()
      .from(jobs)
      .where(
        and(
          eq(jobs.promptNormHash, hash),
          eq(jobs.promptVersion, promptVersion),
          eq(jobs.visibility, "public"),
          eq(jobs.moderationStatus, "passed"),
          eq(jobs.status, "ready"),
          isNull(jobs.deletedAt),
        ),
      )
      .orderBy(desc(jobs.createdAt), desc(jobs.id))
      .limit(1);
    return rows[0] ? toStored(rows[0]) : null;
  }

  async softDelete(id: string, ownerId: string, opts: SoftDeleteOpts = {}): Promise<boolean> {
    return this.markDeleted(
      and(
        eq(jobs.id, id),
        eq(jobs.ownerId, ownerId),
        isNull(jobs.deletedAt),
        inArray(jobs.status, ["ready", "failed"]),
      ),
      opts,
    );
  }

  async softDeleteAny(id: string, opts: SoftDeleteOpts = {}): Promise<boolean> {
    return this.markDeleted(and(eq(jobs.id, id), isNull(jobs.deletedAt)), opts);
  }

  private async markDeleted(where: SQL | undefined, opts: SoftDeleteOpts): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const rows = await tx.update(jobs).set({ deletedAt: new Date() }).where(where).returning({ id: jobs.id });
      if (rows.length === 0) return false;
      if (opts.audit) await tx.insert(auditLog).values(auditRow(opts.audit));
      return true;
    });
  }

  async softDeleteCopies(sourceId: string): Promise<string[]> {
    const res = await this.db.execute(sql`
      with recursive tree(id) as (
        select id from jobs where cache_source_job_id = ${sourceId}::uuid
        union
        select j.id from jobs j join tree t on j.cache_source_job_id = t.id
      )
      update jobs set deleted_at = now()
      where id in (select id from tree) and deleted_at is null
      returning id`);
    return resultRows(res).map((r) => String((r as { id: unknown }).id));
  }

  async setVisibility(
    id: string,
    visibility: Visibility,
    opts?: { onlyIf?: Visibility; onlyUnreviewed?: boolean },
  ): Promise<boolean> {
    const onlyIf = opts?.onlyIf;
    const rows = await this.db
      .update(jobs)
      .set({ visibility })
      .where(
        and(
          eq(jobs.id, id),
          onlyIf !== undefined ? eq(jobs.visibility, onlyIf) : undefined,
          opts?.onlyUnreviewed === true ? isNull(jobs.adminReviewedAt) : undefined,

          visibility === "public" ? eq(jobs.hasUploads, false) : undefined,
        ),
      )
      .returning({ id: jobs.id });
    return rows.length > 0;
  }

  async markAdminReviewed(id: string, at: Date): Promise<boolean> {
    const rows = await this.db
      .update(jobs)
      .set({ adminReviewedAt: at })
      .where(eq(jobs.id, id))
      .returning({ id: jobs.id });
    return rows.length > 0;
  }

  async markStoragePurged(id: string): Promise<boolean> {
    const rows = await this.db
      .update(jobs)
      .set({ storagePurgedAt: sql`now()` })
      .where(and(eq(jobs.id, id), isNotNull(jobs.deletedAt)))
      .returning({ id: jobs.id });
    return rows.length > 0;
  }

  async setModeration(
    id: string,
    status: ModerationStatus,
    checkedAt: Date,
    opts?: { onlyIf?: readonly ModerationStatus[]; onlyAt?: Date },
  ): Promise<boolean> {
    const onlyIf = opts?.onlyIf;
    const onlyAt = opts?.onlyAt;
    const rows = await this.db
      .update(jobs)
      .set({ moderationStatus: status, moderationCheckedAt: checkedAt })
      .where(
        and(
          eq(jobs.id, id),
          onlyIf !== undefined ? inArray(jobs.moderationStatus, [...onlyIf]) : undefined,
          onlyAt !== undefined ? eq(jobs.moderationCheckedAt, onlyAt) : undefined,
        ),
      )
      .returning({ id: jobs.id });
    return rows.length > 0;
  }

  async unlistCopies(sourceId: string): Promise<number> {
    const res = await this.db.execute(sql`
      with recursive tree(id) as (
        select id from jobs where cache_source_job_id = ${sourceId}::uuid
        union
        select j.id from jobs j join tree t on j.cache_source_job_id = t.id
      )
      update jobs set visibility = 'unlisted'
      where id in (select id from tree) and visibility = 'public'
      returning id`);
    return resultRows(res).length;
  }

  async listCopyIds(sourceId: string): Promise<string[]> {
    const res = await this.db.execute(sql`
      with recursive tree(id) as (
        select id from jobs where cache_source_job_id = ${sourceId}::uuid
        union
        select j.id from jobs j join tree t on j.cache_source_job_id = t.id
      )
      select id from tree`);
    return resultRows(res).map((r) => String((r as { id: unknown }).id));
  }

  async listPublicIdsByOwner(ownerId: string): Promise<string[]> {
    const rows = await this.db
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.ownerId, ownerId), eq(jobs.visibility, "public"), isNull(jobs.deletedAt)));
    return rows.map((r) => r.id);
  }

  async listForReconcile(opts: { after?: string; limit: number }): Promise<StoredJob[]> {
    const rows = await this.db
      .select()
      .from(jobs)
      .where(
        and(
          or(
            and(isNull(jobs.deletedAt), isNotNull(jobs.artifactPrefix), eq(jobs.status, "ready")),
            and(isNotNull(jobs.deletedAt), isNull(jobs.storagePurgedAt), inArray(jobs.status, ["ready", "failed"])),
          ),
          opts.after && UUID_RE.test(opts.after) ? gt(jobs.id, opts.after) : undefined,
        ),
      )
      .orderBy(asc(jobs.id))
      .limit(Math.max(1, Math.trunc(opts.limit)));
    return rows.map(toStored);
  }

  async listForModerationSweep(limit: number): Promise<StoredJob[]> {
    const rows = await this.db
      .select()
      .from(jobs)
      .where(
        and(
          eq(jobs.status, "ready"),
          isNull(jobs.deletedAt),
          inArray(jobs.moderationStatus, ["pending", "unavailable"]),
        ),
      )
      .orderBy(sql`${jobs.moderationCheckedAt} asc nulls first`, asc(jobs.createdAt), asc(jobs.id))
      .limit(Math.max(1, Math.trunc(limit)));
    return rows.map(toStored);
  }

  async countToday(opts: { ownerId?: string | null; quotaKind: StoredQuotaKind; day: string }): Promise<number> {
    const { start, end } = istanbulDayRange(opts.day);
    const owner = opts.ownerId == null ? isNull(jobs.ownerId) : eq(jobs.ownerId, opts.ownerId);
    const rows = await this.db
      .select({ n: sql<number>`count(*)::int` })
      .from(jobs)
      .where(
        and(
          gte(jobs.createdAt, start),
          lt(jobs.createdAt, end),
          eq(jobs.quotaKind, opts.quotaKind),
          owner,
          ne(jobs.status, "failed"),
        ),
      );
    return Number(rows[0]?.n ?? 0);
  }
}
