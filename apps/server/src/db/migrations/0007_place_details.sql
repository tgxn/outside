ALTER TABLE "places" ADD COLUMN "details" jsonb;--> statement-breakpoint
ALTER TABLE "places" ADD COLUMN "source_ts" timestamp with time zone;