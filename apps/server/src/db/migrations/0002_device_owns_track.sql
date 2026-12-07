ALTER TABLE "devices" DROP CONSTRAINT "devices_track_id_tracks_id_fk";
--> statement-breakpoint
DROP INDEX "devices_track_idx";--> statement-breakpoint
ALTER TABLE "devices" ALTER COLUMN "token_hash" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "paired_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "devices" ADD CONSTRAINT "devices_track_id_tracks_id_fk" FOREIGN KEY ("track_id") REFERENCES "public"."tracks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "devices" ADD CONSTRAINT "devices_track_id_unique" UNIQUE("track_id");