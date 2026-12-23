import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  real,
  serial,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

export const users = pgTable("users", {
  id: text("id").primaryKey(),
  email: text("email"),
  createdAt: ts("created_at").notNull().defaultNow(),
  role: text("role").notNull().default("user"),
  bannedAt: ts("banned_at"),
  acceptedTermsVersion: text("accepted_terms_version"),
  acceptedTermsAt: ts("accepted_terms_at"),
});

export const jobs = pgTable(
  "jobs",
  {
    id: uuid("id").primaryKey(),
    slug: text("slug").notNull().unique(),
    ownerId: text("owner_id").references(() => users.id),
    status: text("status").notNull(),
    stageDetail: jsonb("stage_detail"),
    errorCode: text("error_code"),
    error: jsonb("error"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    heartbeatAt: ts("heartbeat_at"),
    startedAt: ts("started_at"),
    finishedAt: ts("finished_at"),
    deletedAt: ts("deleted_at"),
    moderationCheckedAt: ts("moderation_checked_at"),
    adminReviewedAt: ts("admin_reviewed_at"),
    storagePurgedAt: ts("storage_purged_at"),

    prompt: text("prompt").notNull(),
    language: text("language"),
    promptNormHash: text("prompt_norm_hash"),

    promptVersion: text("prompt_version").notNull().default("v1"),
    requestedModel: text("requested_model"),
    title: text("title"),
    voice: text("voice").notNull().default("ece"),

    visibility: text("visibility").notNull().default("public"),
    moderationStatus: text("moderation_status").notNull().default("pending"),
    hasUploads: boolean("has_uploads").notNull().default(false),
    quotaKind: text("quota_kind").notNull(),

    llmProvider: text("llm_provider"),
    llmModel: text("llm_model"),
    ttsProvider: text("tts_provider"),
    usedFallback: boolean("used_fallback").notNull().default(false),
    cacheSourceJobId: uuid("cache_source_job_id"),
    tokensIn: integer("tokens_in").notNull().default(0),
    tokensOut: integer("tokens_out").notNull().default(0),
    costUsd: numeric("cost_usd", { precision: 12, scale: 6 }).notNull().default("0"),
    costCr: numeric("cost_cr", { precision: 14, scale: 4 }).notNull().default("0"),
    ttsSeconds: real("tts_seconds").notNull().default(0),

    artifactPrefix: text("artifact_prefix"),
    durationS: real("duration_s"),
  },
  (t) => [
    index("jobs_owner_created_idx").on(t.ownerId, t.createdAt),
    index("jobs_prompt_cache_idx")
      .on(t.promptNormHash, t.promptVersion, t.voice)
      .where(
        sql`${t.visibility} = 'public' and ${t.moderationStatus} = 'passed' and ${t.status} = 'ready' and ${t.deletedAt} is null`,
      ),
    index("jobs_visibility_created_idx").on(t.visibility, t.createdAt),
    index("jobs_status_idx").on(t.status),
    index("jobs_heartbeat_idx")
      .on(t.status, t.heartbeatAt)
      .where(sql`${t.status} not in ('ready', 'failed')`),
    index("jobs_gallery_idx")
      .on(t.createdAt.desc().nullsFirst(), t.id.desc().nullsFirst())
      .where(
        sql`${t.visibility} = 'public' and ${t.moderationStatus} = 'passed' and ${t.status} = 'ready' and ${t.deletedAt} is null`,
      ),
    index("jobs_moderation_sweep_idx")
      .on(t.moderationStatus)
      .where(
        sql`${t.moderationStatus} in ('pending', 'unavailable') and ${t.status} = 'ready' and ${t.deletedAt} is null`,
      ),
  ],
);

export const spendDaily = pgTable(
  "spend_daily",
  {
    day: date("day", { mode: "string" }).notNull(),
    provider: text("provider").notNull(),
    usd: numeric("usd").notNull().default("0"),
    cr: numeric("cr").notNull().default("0"),
    reservedUsd: numeric("reserved_usd").notNull().default("0"),
  },
  (t) => [primaryKey({ columns: [t.day, t.provider] })],
);

export const spendReservations = pgTable("spend_reservations", {
  jobId: uuid("job_id").primaryKey(),
  day: date("day", { mode: "string" }).notNull(),
  usd: numeric("usd").notNull(),
  at: ts("at").notNull().defaultNow(),
});

export const reports = pgTable(
  "reports",
  {
    id: serial("id").primaryKey(),
    jobId: uuid("job_id").notNull(),
    reporterId: text("reporter_id").notNull(),
    reason: text("reason"),
    detail: text("detail"),
    status: text("status").notNull().default("open"),
    createdAt: ts("created_at").notNull().defaultNow(),
    resolvedAt: ts("resolved_at"),
    resolvedBy: text("resolved_by"),
  },
  (t) => [
    unique("reports_job_reporter_uq").on(t.jobId, t.reporterId),
    index("reports_open_job_idx")
      .on(t.jobId)
      .where(sql`${t.status} = 'open'`),
  ],
);

export const feedback = pgTable(
  "feedback",
  {
    jobId: uuid("job_id").notNull(),
    ownerId: text("owner_id").notNull(),
    rating: integer("rating").notNull(),
    tags: text("tags").array(),
    comment: text("comment"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.jobId, t.ownerId] }),
    check("feedback_rating_range", sql`${t.rating} between 0 and 10`),
  ],
);

export const auditLog = pgTable(
  "audit_log",
  {
    id: serial("id").primaryKey(),
    at: ts("at").notNull().defaultNow(),
    actorId: text("actor_id").notNull(),
    action: text("action").notNull(),
    targetType: text("target_type").notNull(),
    targetId: text("target_id").notNull(),
    meta: jsonb("meta")
      .notNull()
      .default(sql`'{}'::jsonb`),
  },
  (t) => [index("audit_log_at_idx").on(t.at.desc(), t.id.desc())],
);

export const quotaUsage = pgTable(
  "quota_usage",
  {
    ownerId: text("owner_id").notNull(),
    kind: text("kind").notNull(),
    day: date("day", { mode: "string" }).notNull(),
    used: integer("used").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.ownerId, t.kind, t.day] }), check("quota_usage_used_nonneg", sql`${t.used} >= 0`)],
);

export const creditBalances = pgTable(
  "credit_balances",
  {
    ownerId: text("owner_id").primaryKey(),
    balance: integer("balance").notNull(),
    lastTopupDay: text("last_topup_day").notNull(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [check("credit_balances_balance_nonneg", sql`${t.balance} >= 0`)],
);

export const quotaDebits = pgTable("quota_debits", {
  jobId: text("job_id").primaryKey(),
  ownerId: text("owner_id").notNull(),
  kind: text("kind").notNull(),
  day: date("day", { mode: "string" }).notNull(),
  at: ts("at").notNull().defaultNow(),
});
