CREATE TABLE "feedback" (
	"job_id" uuid NOT NULL,
	"owner_id" text NOT NULL,
	"rating" integer NOT NULL,
	"tags" text[],
	"comment" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "feedback_job_id_owner_id_pk" PRIMARY KEY("job_id","owner_id"),
	CONSTRAINT "feedback_rating_range" CHECK ("feedback"."rating" between 0 and 10)
);
--> statement-breakpoint
CREATE TABLE "invites" (
	"code" text PRIMARY KEY NOT NULL,
	"max_uses" integer DEFAULT 1 NOT NULL,
	"uses" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"note" text
);
--> statement-breakpoint
CREATE TABLE "jobs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"owner_id" text,
	"status" text NOT NULL,
	"stage_detail" jsonb,
	"error_code" text,
	"error" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"prompt" text NOT NULL,
	"language" text,
	"prompt_norm_hash" text,
	"prompt_version" text DEFAULT 'v1' NOT NULL,
	"title" text,
	"voice" text DEFAULT 'ece' NOT NULL,
	"visibility" text DEFAULT 'public' NOT NULL,
	"moderation_status" text DEFAULT 'pending' NOT NULL,
	"has_uploads" boolean DEFAULT false NOT NULL,
	"quota_kind" text NOT NULL,
	"llm_provider" text,
	"llm_model" text,
	"tts_provider" text,
	"used_fallback" boolean DEFAULT false NOT NULL,
	"cache_source_job_id" uuid,
	"tokens_in" integer DEFAULT 0 NOT NULL,
	"tokens_out" integer DEFAULT 0 NOT NULL,
	"cost_usd" numeric(12, 6) DEFAULT '0' NOT NULL,
	"cost_cr" numeric(14, 4) DEFAULT '0' NOT NULL,
	"tts_seconds" real DEFAULT 0 NOT NULL,
	"artifact_prefix" text,
	"duration_s" real,
	CONSTRAINT "jobs_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "reports" (
	"id" serial PRIMARY KEY NOT NULL,
	"job_id" uuid NOT NULL,
	"reporter_id" text NOT NULL,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	CONSTRAINT "reports_job_reporter_uq" UNIQUE("job_id","reporter_id")
);
--> statement-breakpoint
CREATE TABLE "spend_daily" (
	"day" date NOT NULL,
	"provider" text NOT NULL,
	"usd" numeric DEFAULT '0' NOT NULL,
	"cr" numeric DEFAULT '0' NOT NULL,
	"reserved_usd" numeric DEFAULT '0' NOT NULL,
	CONSTRAINT "spend_daily_day_provider_pk" PRIMARY KEY("day","provider")
);
--> statement-breakpoint
CREATE TABLE "spend_reservations" (
	"job_id" uuid PRIMARY KEY NOT NULL,
	"day" date NOT NULL,
	"usd" numeric NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" text PRIMARY KEY NOT NULL,
	"email" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"role" text DEFAULT 'user' NOT NULL,
	"banned_at" timestamp with time zone,
	"invite_redeemed_at" timestamp with time zone,
	"accepted_terms_version" text
);
--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "jobs_owner_created_idx" ON "jobs" USING btree ("owner_id","created_at");--> statement-breakpoint
CREATE INDEX "jobs_prompt_cache_idx" ON "jobs" USING btree ("prompt_norm_hash","prompt_version","voice") WHERE "jobs"."visibility" = 'public' and "jobs"."moderation_status" = 'passed' and "jobs"."status" = 'ready' and "jobs"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "jobs_visibility_created_idx" ON "jobs" USING btree ("visibility","created_at");--> statement-breakpoint
CREATE INDEX "jobs_status_idx" ON "jobs" USING btree ("status");