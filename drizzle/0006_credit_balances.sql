CREATE TABLE "credit_balances" (
	"owner_id" text PRIMARY KEY NOT NULL,
	"balance" integer NOT NULL,
	"last_topup_day" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "credit_balances_balance_nonneg" CHECK ("credit_balances"."balance" >= 0)
);

--> statement-breakpoint
INSERT INTO "credit_balances" ("owner_id", "balance", "last_topup_day")
SELECT "owner_id", GREATEST(0, 3 - "used"), to_char((now() AT TIME ZONE 'Europe/Istanbul')::date, 'YYYY-MM-DD')
FROM "quota_usage"
WHERE "kind" = 'system'
  AND "day" = (now() AT TIME ZONE 'Europe/Istanbul')::date
ON CONFLICT DO NOTHING;
