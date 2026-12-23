DROP TABLE IF EXISTS "invites" CASCADE;--> statement-breakpoint
ALTER TABLE "users" DROP COLUMN IF EXISTS "invite_redeemed_at";
