CREATE SEQUENCE "public"."sync_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1;--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY NOT NULL,
	"username" "citext" NOT NULL,
	"display_name" text,
	"password_hash" text NOT NULL,
	"role" text DEFAULT 'user' NOT NULL,
	"can_upload" boolean DEFAULT false NOT NULL,
	"timezone" text DEFAULT 'UTC' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"disabled_at" timestamp with time zone,
	CONSTRAINT "users_username_unique" UNIQUE("username"),
	CONSTRAINT "users_role_check" CHECK ("users"."role" in ('admin', 'user'))
);
--> statement-breakpoint
CREATE TABLE "devices" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"platform" text,
	"track_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"config" jsonb NOT NULL,
	"config_rev" integer DEFAULT 1 NOT NULL,
	"cert_pin" text,
	"last_seen_at" timestamp with time zone,
	"last_status" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "devices_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "track_access" (
	"track_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"access" text NOT NULL,
	CONSTRAINT "track_access_track_id_user_id_pk" PRIMARY KEY("track_id","user_id"),
	CONSTRAINT "track_access_access_check" CHECK ("track_access"."access" in ('read', 'write'))
);
--> statement-breakpoint
CREATE TABLE "tracks" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"source_type" text NOT NULL,
	"origin_key" text,
	"color" text NOT NULL,
	"icon" text,
	"processing" jsonb NOT NULL,
	"processing_rev" integer DEFAULT 1 NOT NULL,
	"active_version_id" uuid,
	"ha_publish" boolean DEFAULT false NOT NULL,
	"point_count" bigint DEFAULT 0 NOT NULL,
	"first_ts" timestamp with time zone,
	"last_ts" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tracks_source_type_check" CHECK ("tracks"."source_type" in ('phone', 'import', 'ha', 'vehicle', 'watch', 'manual'))
);
--> statement-breakpoint
CREATE TABLE "activities" (
	"id" uuid PRIMARY KEY NOT NULL,
	"track_id" uuid NOT NULL,
	"import_id" uuid,
	"external_id" text,
	"name" text,
	"sport" text DEFAULT 'other' NOT NULL,
	"start_ts" timestamp with time zone NOT NULL,
	"end_ts" timestamp with time zone NOT NULL,
	"distance_m" real,
	"duration_s" real,
	"moving_s" real,
	"elevation_gain_m" real,
	"stats" jsonb,
	"source_file" text
);
--> statement-breakpoint
CREATE TABLE "points" (
	"track_id" uuid NOT NULL,
	"ts" timestamp with time zone NOT NULL,
	"geom" geometry(Point, 4326) NOT NULL,
	"accuracy" real,
	"altitude" real,
	"vertical_accuracy" real,
	"speed" real,
	"bearing" real,
	"source" text,
	"battery" smallint,
	"charging" boolean,
	"network" text,
	"activity" text,
	"activity_confidence" smallint,
	"metrics" jsonb,
	"import_id" uuid,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"extra" jsonb,
	CONSTRAINT "points_track_id_ts_pk" PRIMARY KEY("track_id","ts")
);
--> statement-breakpoint
CREATE TABLE "cell_months" (
	"track_id" uuid NOT NULL,
	"version_id" uuid NOT NULL,
	"month" date NOT NULL,
	"res" smallint NOT NULL,
	"cell" bigint NOT NULL,
	"center" geometry(Point, 4326) NOT NULL,
	"hits" integer NOT NULL,
	"first_ts" timestamp with time zone NOT NULL,
	"last_ts" timestamp with time zone NOT NULL,
	CONSTRAINT "cell_months_track_id_version_id_month_res_cell_pk" PRIMARY KEY("track_id","version_id","month","res","cell")
);
--> statement-breakpoint
CREATE TABLE "point_flags" (
	"version_id" uuid NOT NULL,
	"ts" timestamp with time zone NOT NULL,
	"stage" text NOT NULL,
	"flag" text NOT NULL,
	"detail" jsonb,
	CONSTRAINT "point_flags_version_id_ts_stage_pk" PRIMARY KEY("version_id","ts","stage")
);
--> statement-breakpoint
CREATE TABLE "processed_points" (
	"version_id" uuid NOT NULL,
	"ts" timestamp with time zone NOT NULL,
	"geom" geometry(Point, 4326) NOT NULL,
	"accuracy" real,
	"speed" real,
	"bearing" real,
	"state" text NOT NULL,
	"segment_id" uuid,
	CONSTRAINT "processed_points_version_id_ts_pk" PRIMARY KEY("version_id","ts")
);
--> statement-breakpoint
CREATE TABLE "segments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"track_id" uuid NOT NULL,
	"version_id" uuid,
	"source" text NOT NULL,
	"kind" text NOT NULL,
	"start_ts" timestamp with time zone NOT NULL,
	"end_ts" timestamp with time zone NOT NULL,
	"geom" geometry(Geometry, 4326),
	"mode" text,
	"mode_confidence" real,
	"distance_m" real,
	"place_id" uuid,
	"import_id" uuid,
	"stats" jsonb
);
--> statement-breakpoint
CREATE TABLE "track_days" (
	"track_id" uuid NOT NULL,
	"version_id" uuid NOT NULL,
	"day" date NOT NULL,
	"start_ts" timestamp with time zone NOT NULL,
	"end_ts" timestamp with time zone NOT NULL,
	"point_count" integer NOT NULL,
	"distance_m" real DEFAULT 0 NOT NULL,
	"moving_s" real DEFAULT 0 NOT NULL,
	"bbox" geometry(Polygon, 4326),
	"line_hi" geometry(MultiLineStringM, 4326),
	"line_mid" geometry(MultiLineStringM, 4326),
	"line_lo" geometry(MultiLineStringM, 4326),
	"modes" jsonb,
	CONSTRAINT "track_days_track_id_version_id_day_pk" PRIMARY KEY("track_id","version_id","day")
);
--> statement-breakpoint
CREATE TABLE "track_overrides" (
	"id" uuid PRIMARY KEY NOT NULL,
	"track_id" uuid NOT NULL,
	"from_ts" timestamp with time zone NOT NULL,
	"to_ts" timestamp with time zone NOT NULL,
	"action" text NOT NULL,
	"note" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "track_overrides_action_check" CHECK ("track_overrides"."action" in ('exclude', 'include'))
);
--> statement-breakpoint
CREATE TABLE "track_versions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"track_id" uuid NOT NULL,
	"config" jsonb NOT NULL,
	"processing_rev" integer NOT NULL,
	"pipeline_version" text NOT NULL,
	"status" text NOT NULL,
	"range_from" timestamp with time zone,
	"range_to" timestamp with time zone,
	"stats" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "track_versions_status_check" CHECK ("track_versions"."status" in ('building', 'ready', 'failed', 'superseded'))
);
--> statement-breakpoint
CREATE TABLE "notes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"deleted_at" timestamp with time zone,
	"seq" bigint DEFAULT nextval('sync_seq') NOT NULL,
	"ts" timestamp with time zone NOT NULL,
	"geom" geometry(Point, 4326) NOT NULL,
	"title" text,
	"body" text,
	"place_id" uuid,
	"tag_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL
);
--> statement-breakpoint
CREATE TABLE "places" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"deleted_at" timestamp with time zone,
	"seq" bigint DEFAULT nextval('sync_seq') NOT NULL,
	"name" text NOT NULL,
	"notes" text,
	"geom" geometry(Geometry, 4326) NOT NULL,
	"radius_m" real DEFAULT 75,
	"source" text DEFAULT 'manual' NOT NULL,
	"external_ids" jsonb,
	"tag_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tag_groups" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"deleted_at" timestamp with time zone,
	"seq" bigint DEFAULT nextval('sync_seq') NOT NULL,
	"name" text NOT NULL,
	"color" text
);
--> statement-breakpoint
CREATE TABLE "tags" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"deleted_at" timestamp with time zone,
	"seq" bigint DEFAULT nextval('sync_seq') NOT NULL,
	"name" text NOT NULL,
	"color" text,
	"group_id" uuid
);
--> statement-breakpoint
CREATE TABLE "imports" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_id" uuid NOT NULL,
	"importer_id" text,
	"files" jsonb NOT NULL,
	"status" text NOT NULL,
	"analysis" jsonb,
	"options" jsonb,
	"progress" jsonb,
	"stats" jsonb,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "integration_mappings" (
	"integration_id" uuid NOT NULL,
	"external_key" text NOT NULL,
	"track_id" uuid NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	CONSTRAINT "integration_mappings_integration_id_external_key_pk" PRIMARY KEY("integration_id","external_key")
);
--> statement-breakpoint
CREATE TABLE "integrations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"config" jsonb NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"status" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "integrations_kind_check" CHECK ("integrations"."kind" in ('home-assistant', 'mqtt'))
);
--> statement-breakpoint
CREATE TABLE "layer_features" (
	"id" uuid PRIMARY KEY NOT NULL,
	"layer_id" uuid NOT NULL,
	"geom" geometry(Geometry, 4326) NOT NULL,
	"properties" jsonb
);
--> statement-breakpoint
CREATE TABLE "layers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"style" jsonb,
	"source_url" text,
	"import_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "devices" ADD CONSTRAINT "devices_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "devices" ADD CONSTRAINT "devices_track_id_tracks_id_fk" FOREIGN KEY ("track_id") REFERENCES "public"."tracks"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "track_access" ADD CONSTRAINT "track_access_track_id_tracks_id_fk" FOREIGN KEY ("track_id") REFERENCES "public"."tracks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "track_access" ADD CONSTRAINT "track_access_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tracks" ADD CONSTRAINT "tracks_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tracks" ADD CONSTRAINT "tracks_active_version_id_track_versions_id_fk" FOREIGN KEY ("active_version_id") REFERENCES "public"."track_versions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activities" ADD CONSTRAINT "activities_track_id_tracks_id_fk" FOREIGN KEY ("track_id") REFERENCES "public"."tracks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activities" ADD CONSTRAINT "activities_import_id_imports_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."imports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "points" ADD CONSTRAINT "points_track_id_tracks_id_fk" FOREIGN KEY ("track_id") REFERENCES "public"."tracks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "points" ADD CONSTRAINT "points_import_id_imports_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."imports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cell_months" ADD CONSTRAINT "cell_months_track_id_tracks_id_fk" FOREIGN KEY ("track_id") REFERENCES "public"."tracks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cell_months" ADD CONSTRAINT "cell_months_version_id_track_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."track_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "point_flags" ADD CONSTRAINT "point_flags_version_id_track_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."track_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "processed_points" ADD CONSTRAINT "processed_points_version_id_track_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."track_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "segments" ADD CONSTRAINT "segments_track_id_tracks_id_fk" FOREIGN KEY ("track_id") REFERENCES "public"."tracks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "segments" ADD CONSTRAINT "segments_version_id_track_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."track_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "segments" ADD CONSTRAINT "segments_place_id_places_id_fk" FOREIGN KEY ("place_id") REFERENCES "public"."places"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "segments" ADD CONSTRAINT "segments_import_id_imports_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."imports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "track_days" ADD CONSTRAINT "track_days_track_id_tracks_id_fk" FOREIGN KEY ("track_id") REFERENCES "public"."tracks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "track_days" ADD CONSTRAINT "track_days_version_id_track_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."track_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "track_overrides" ADD CONSTRAINT "track_overrides_track_id_tracks_id_fk" FOREIGN KEY ("track_id") REFERENCES "public"."tracks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "track_overrides" ADD CONSTRAINT "track_overrides_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "track_versions" ADD CONSTRAINT "track_versions_track_id_tracks_id_fk" FOREIGN KEY ("track_id") REFERENCES "public"."tracks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notes" ADD CONSTRAINT "notes_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notes" ADD CONSTRAINT "notes_place_id_places_id_fk" FOREIGN KEY ("place_id") REFERENCES "public"."places"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "places" ADD CONSTRAINT "places_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tag_groups" ADD CONSTRAINT "tag_groups_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tags" ADD CONSTRAINT "tags_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tags" ADD CONSTRAINT "tags_group_id_tag_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."tag_groups"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "imports" ADD CONSTRAINT "imports_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "integration_mappings" ADD CONSTRAINT "integration_mappings_integration_id_integrations_id_fk" FOREIGN KEY ("integration_id") REFERENCES "public"."integrations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "integration_mappings" ADD CONSTRAINT "integration_mappings_track_id_tracks_id_fk" FOREIGN KEY ("track_id") REFERENCES "public"."tracks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "integrations" ADD CONSTRAINT "integrations_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "layer_features" ADD CONSTRAINT "layer_features_layer_id_layers_id_fk" FOREIGN KEY ("layer_id") REFERENCES "public"."layers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "layers" ADD CONSTRAINT "layers_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "layers" ADD CONSTRAINT "layers_import_id_imports_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."imports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "devices_user_idx" ON "devices" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "devices_track_idx" ON "devices" USING btree ("track_id");--> statement-breakpoint
CREATE INDEX "track_access_user_idx" ON "track_access" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "tracks_owner_idx" ON "tracks" USING btree ("owner_id");--> statement-breakpoint
CREATE UNIQUE INDEX "tracks_owner_origin_key_uq" ON "tracks" USING btree ("owner_id","origin_key") WHERE "tracks"."origin_key" is not null;--> statement-breakpoint
CREATE INDEX "activities_track_start_idx" ON "activities" USING btree ("track_id","start_ts");--> statement-breakpoint
CREATE INDEX "activities_import_idx" ON "activities" USING btree ("import_id") WHERE "activities"."import_id" is not null;--> statement-breakpoint
CREATE INDEX "points_geom_gist" ON "points" USING gist ("geom");--> statement-breakpoint
CREATE INDEX "points_import_idx" ON "points" USING btree ("import_id") WHERE "points"."import_id" is not null;--> statement-breakpoint
CREATE INDEX "cell_months_center_gist" ON "cell_months" USING gist ("center");--> statement-breakpoint
CREATE INDEX "processed_points_geom_gist" ON "processed_points" USING gist ("geom");--> statement-breakpoint
CREATE INDEX "segments_track_start_idx" ON "segments" USING btree ("track_id","start_ts");--> statement-breakpoint
CREATE INDEX "segments_version_idx" ON "segments" USING btree ("version_id");--> statement-breakpoint
CREATE INDEX "track_days_bbox_gist" ON "track_days" USING gist ("bbox");--> statement-breakpoint
CREATE INDEX "track_overrides_track_idx" ON "track_overrides" USING btree ("track_id","from_ts");--> statement-breakpoint
CREATE INDEX "track_versions_track_idx" ON "track_versions" USING btree ("track_id");--> statement-breakpoint
CREATE INDEX "notes_owner_seq_idx" ON "notes" USING btree ("owner_id","seq");--> statement-breakpoint
CREATE INDEX "notes_geom_gist" ON "notes" USING gist ("geom");--> statement-breakpoint
CREATE INDEX "notes_tag_ids_gin" ON "notes" USING gin ("tag_ids");--> statement-breakpoint
CREATE INDEX "places_owner_seq_idx" ON "places" USING btree ("owner_id","seq");--> statement-breakpoint
CREATE INDEX "places_geom_gist" ON "places" USING gist ("geom");--> statement-breakpoint
CREATE INDEX "places_tag_ids_gin" ON "places" USING gin ("tag_ids");--> statement-breakpoint
CREATE INDEX "tag_groups_owner_seq_idx" ON "tag_groups" USING btree ("owner_id","seq");--> statement-breakpoint
CREATE INDEX "tags_owner_seq_idx" ON "tags" USING btree ("owner_id","seq");--> statement-breakpoint
CREATE INDEX "imports_owner_idx" ON "imports" USING btree ("owner_id","created_at");--> statement-breakpoint
CREATE INDEX "layer_features_layer_idx" ON "layer_features" USING btree ("layer_id");--> statement-breakpoint
CREATE INDEX "layer_features_geom_gist" ON "layer_features" USING gist ("geom");