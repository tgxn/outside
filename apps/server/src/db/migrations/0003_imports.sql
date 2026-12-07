ALTER TABLE "notes" ADD COLUMN "import_id" uuid;--> statement-breakpoint
ALTER TABLE "places" ADD COLUMN "import_id" uuid;--> statement-breakpoint
ALTER TABLE "tag_groups" ADD COLUMN "import_id" uuid;--> statement-breakpoint
ALTER TABLE "tags" ADD COLUMN "import_id" uuid;--> statement-breakpoint
ALTER TABLE "notes" ADD CONSTRAINT "notes_import_id_imports_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."imports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "places" ADD CONSTRAINT "places_import_id_imports_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."imports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tag_groups" ADD CONSTRAINT "tag_groups_import_id_imports_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."imports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tags" ADD CONSTRAINT "tags_import_id_imports_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."imports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "activities_track_external_uq" ON "activities" USING btree ("track_id","external_id") WHERE "activities"."external_id" is not null;--> statement-breakpoint
CREATE INDEX "segments_import_idx" ON "segments" USING btree ("import_id") WHERE "segments"."import_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "segments_google_uq" ON "segments" USING btree ("track_id","kind","start_ts") WHERE "segments"."source" = 'google';--> statement-breakpoint
CREATE INDEX "notes_import_idx" ON "notes" USING btree ("import_id") WHERE "notes"."import_id" is not null;--> statement-breakpoint
CREATE INDEX "places_import_idx" ON "places" USING btree ("import_id") WHERE "places"."import_id" is not null;--> statement-breakpoint
CREATE INDEX "tag_groups_import_idx" ON "tag_groups" USING btree ("import_id") WHERE "tag_groups"."import_id" is not null;--> statement-breakpoint
CREATE INDEX "tags_import_idx" ON "tags" USING btree ("import_id") WHERE "tags"."import_id" is not null;