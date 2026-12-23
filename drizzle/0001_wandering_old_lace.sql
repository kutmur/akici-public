ALTER TABLE "jobs" ADD COLUMN "moderation_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "detail" text;--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "status" text DEFAULT 'open' NOT NULL;--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "resolved_by" text;--> statement-breakpoint
CREATE INDEX "jobs_gallery_idx" ON "jobs" USING btree ("created_at" DESC NULLS FIRST,"id" DESC NULLS FIRST) WHERE "jobs"."visibility" = 'public' and "jobs"."moderation_status" = 'passed' and "jobs"."status" = 'ready' and "jobs"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "jobs_moderation_sweep_idx" ON "jobs" USING btree ("moderation_status") WHERE "jobs"."moderation_status" in ('pending', 'unavailable') and "jobs"."status" = 'ready' and "jobs"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "reports_open_job_idx" ON "reports" USING btree ("job_id") WHERE "reports"."status" = 'open';