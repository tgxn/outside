CREATE TABLE "track_origins" (
	"owner_id" uuid NOT NULL,
	"origin_key" text NOT NULL,
	"track_id" uuid NOT NULL,
	CONSTRAINT "track_origins_owner_id_origin_key_pk" PRIMARY KEY("owner_id","origin_key")
);
--> statement-breakpoint
CREATE TABLE "map_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"map_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"ref_id" uuid,
	"params" jsonb,
	"visible" boolean DEFAULT true NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	"label" text,
	"style" jsonb,
	CONSTRAINT "map_items_kind_check" CHECK ("map_items"."kind" in ('track', 'segments', 'layer', 'tag', 'tag_group', 'place', 'own_content'))
);
--> statement-breakpoint
CREATE TABLE "maps" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"kind" text DEFAULT 'standard' NOT NULL,
	"theme" text,
	"view" jsonb,
	"import_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "maps_kind_check" CHECK ("maps"."kind" in ('personal', 'standard'))
);
--> statement-breakpoint
DROP INDEX "tracks_owner_origin_key_uq";--> statement-breakpoint
ALTER TABLE "track_origins" ADD CONSTRAINT "track_origins_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "track_origins" ADD CONSTRAINT "track_origins_track_id_tracks_id_fk" FOREIGN KEY ("track_id") REFERENCES "public"."tracks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "map_items" ADD CONSTRAINT "map_items_map_id_maps_id_fk" FOREIGN KEY ("map_id") REFERENCES "public"."maps"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maps" ADD CONSTRAINT "maps_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maps" ADD CONSTRAINT "maps_import_id_imports_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."imports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "track_origins_track_idx" ON "track_origins" USING btree ("track_id");--> statement-breakpoint
CREATE INDEX "map_items_map_idx" ON "map_items" USING btree ("map_id","sort");--> statement-breakpoint
CREATE INDEX "map_items_ref_idx" ON "map_items" USING btree ("ref_id");--> statement-breakpoint
CREATE INDEX "maps_owner_idx" ON "maps" USING btree ("owner_id");--> statement-breakpoint
CREATE UNIQUE INDEX "maps_one_personal_uq" ON "maps" USING btree ("owner_id") WHERE "maps"."kind" = 'personal';--> statement-breakpoint
-- Existing import tracks keep being found on re-import: copy their origin key into track_origins.
INSERT INTO "track_origins" ("owner_id", "origin_key", "track_id") SELECT "owner_id", "origin_key", "id" FROM "tracks" WHERE "origin_key" IS NOT NULL ON CONFLICT DO NOTHING;
