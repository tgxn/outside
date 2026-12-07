ALTER TABLE "layer_features" ALTER COLUMN "layer_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "notes" ADD COLUMN "style" jsonb;--> statement-breakpoint
ALTER TABLE "places" ADD COLUMN "style" jsonb;--> statement-breakpoint
ALTER TABLE "tags" ADD COLUMN "description" text;--> statement-breakpoint
ALTER TABLE "tags" ADD COLUMN "style" jsonb;--> statement-breakpoint
ALTER TABLE "tags" ADD COLUMN "system" text;--> statement-breakpoint
ALTER TABLE "layer_features" ADD COLUMN "owner_id" uuid;--> statement-breakpoint
ALTER TABLE "layer_features" ADD COLUMN "tag_id" uuid;--> statement-breakpoint
ALTER TABLE "layer_features" ADD COLUMN "style" jsonb;--> statement-breakpoint
ALTER TABLE "layer_features" ADD COLUMN "import_id" uuid;--> statement-breakpoint
ALTER TABLE "layer_features" ADD COLUMN "created_at" timestamp with time zone DEFAULT now();--> statement-breakpoint
ALTER TABLE "layer_features" ADD CONSTRAINT "layer_features_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "layer_features" ADD CONSTRAINT "layer_features_tag_id_tags_id_fk" FOREIGN KEY ("tag_id") REFERENCES "public"."tags"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "layer_features" ADD CONSTRAINT "layer_features_import_id_imports_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."imports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "tags_my_places_uq" ON "tags" USING btree ("owner_id") WHERE "tags"."system" = 'my-places' and "tags"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "layer_features_tag_idx" ON "layer_features" USING btree ("tag_id");--> statement-breakpoint
CREATE INDEX "layer_features_import_idx" ON "layer_features" USING btree ("import_id") WHERE "layer_features"."import_id" is not null;