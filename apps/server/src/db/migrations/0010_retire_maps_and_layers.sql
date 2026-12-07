-- Step 3f: lines and areas belong to a custom map now; layers and server-side maps go
-- (docs/adr/0018-tracks-and-custom-maps.md). 0009_custom_maps_data moved their data.
ALTER TABLE "layer_features" DROP CONSTRAINT "layer_features_layer_id_layers_id_fk";--> statement-breakpoint
DROP INDEX "layer_features_layer_idx";--> statement-breakpoint
ALTER TABLE "layer_features" ALTER COLUMN "owner_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "layer_features" ALTER COLUMN "tag_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "layer_features" ALTER COLUMN "created_at" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "layer_features" DROP COLUMN "layer_id";--> statement-breakpoint
DROP TABLE "layers" CASCADE;--> statement-breakpoint
DROP TABLE "map_items" CASCADE;--> statement-breakpoint
DROP TABLE "maps" CASCADE;
