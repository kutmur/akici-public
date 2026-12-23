CREATE TABLE "audit_log" (
	"id" serial PRIMARY KEY NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor_id" text NOT NULL,
	"action" text NOT NULL,
	"target_type" text NOT NULL,
	"target_id" text NOT NULL,
	"meta" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quota_debits" (
	"job_id" text PRIMARY KEY NOT NULL,
	"owner_id" text NOT NULL,
	"kind" text NOT NULL,
	"day" date NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quota_usage" (
	"owner_id" text NOT NULL,
	"kind" text NOT NULL,
	"day" date NOT NULL,
	"used" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "quota_usage_owner_id_kind_day_pk" PRIMARY KEY("owner_id","kind","day"),
	CONSTRAINT "quota_usage_used_nonneg" CHECK ("quota_usage"."used" >= 0)
);
--> statement-breakpoint
CREATE INDEX "audit_log_at_idx" ON "audit_log" USING btree ("at" DESC NULLS LAST,"id" DESC NULLS LAST);
--> statement-breakpoint
INSERT INTO "quota_debits" ("job_id", "owner_id", "kind", "day")
SELECT "id"::text, COALESCE("owner_id", 'anonymous'), "quota_kind", ((now() AT TIME ZONE 'Europe/Istanbul')::date)
FROM "jobs"
WHERE "quota_kind" = 'system'
  AND "status" <> 'failed'
  AND ("created_at" AT TIME ZONE 'Europe/Istanbul')::date = (now() AT TIME ZONE 'Europe/Istanbul')::date
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "quota_usage" ("owner_id", "kind", "day", "used")
SELECT "owner_id", "kind", "day", count(*)::int
FROM "quota_debits"
GROUP BY "owner_id", "kind", "day"
ON CONFLICT DO NOTHING;
