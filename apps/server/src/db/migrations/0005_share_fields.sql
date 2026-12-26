ALTER TABLE "track_access" DROP CONSTRAINT "track_access_access_check";--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "share_fields" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "track_access" ADD COLUMN "fields" text[];--> statement-breakpoint
ALTER TABLE "track_access" DROP COLUMN "access";