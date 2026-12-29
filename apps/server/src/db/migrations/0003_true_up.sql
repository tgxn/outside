ALTER TABLE "track_days" RENAME COLUMN "line_hi" TO "line";--> statement-breakpoint
ALTER TABLE "tracks" DROP CONSTRAINT "tracks_source_type_check";--> statement-breakpoint
ALTER TABLE "notes" DROP CONSTRAINT "notes_place_id_places_id_fk";
--> statement-breakpoint
ALTER TABLE "tracks" DROP COLUMN "icon";--> statement-breakpoint
ALTER TABLE "tracks" DROP COLUMN "ha_publish";--> statement-breakpoint
ALTER TABLE "track_days" DROP COLUMN "moving_s";--> statement-breakpoint
ALTER TABLE "track_days" DROP COLUMN "line_mid";--> statement-breakpoint
ALTER TABLE "track_days" DROP COLUMN "line_lo";--> statement-breakpoint
ALTER TABLE "track_days" DROP COLUMN "modes";--> statement-breakpoint
ALTER TABLE "notes" DROP COLUMN "place_id";--> statement-breakpoint
-- The ha, vehicle and manual track types are gone (nothing made them); any such track becomes an import.
UPDATE "tracks" SET "source_type" = 'import' WHERE "source_type" IN ('ha', 'vehicle', 'manual');--> statement-breakpoint
ALTER TABLE "tracks" ADD CONSTRAINT "tracks_source_type_check" CHECK ("tracks"."source_type" in ('phone', 'import', 'watch'));