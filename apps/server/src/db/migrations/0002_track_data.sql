CREATE TABLE "device_readings" (
	"track_id" uuid NOT NULL,
	"ts" timestamp with time zone NOT NULL,
	"data" jsonb NOT NULL,
	"import_id" uuid,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "device_readings_track_id_ts_pk" PRIMARY KEY("track_id","ts")
);
--> statement-breakpoint
CREATE TABLE "health_records" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"device_id" uuid,
	"import_id" uuid,
	"metric" text NOT NULL,
	"source" text NOT NULL,
	"origin" text,
	"external_id" text NOT NULL,
	"start_ts" timestamp with time zone NOT NULL,
	"end_ts" timestamp with time zone NOT NULL,
	"value" real,
	"offsets_ms" integer[],
	"values" real[],
	"modified_at" timestamp with time zone,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "health_records_metric_check" CHECK ("health_records"."metric" in ('steps', 'hr', 'cad', 'power')),
	CONSTRAINT "health_records_source_check" CHECK ("health_records"."source" in ('health-connect', 'import')),
	CONSTRAINT "health_records_span_check" CHECK ("health_records"."end_ts" >= "health_records"."start_ts"),
	CONSTRAINT "health_records_value_check" CHECK (("health_records"."value" is not null and "health_records"."offsets_ms" is null and "health_records"."values" is null)
        or ("health_records"."value" is null and "health_records"."offsets_ms" is not null and "health_records"."values" is not null
            and cardinality("health_records"."offsets_ms") > 0 and cardinality("health_records"."offsets_ms") = cardinality("health_records"."values")))
);
--> statement-breakpoint
ALTER TABLE "device_readings" ADD CONSTRAINT "device_readings_track_id_tracks_id_fk" FOREIGN KEY ("track_id") REFERENCES "public"."tracks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_readings" ADD CONSTRAINT "device_readings_import_id_imports_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."imports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "health_records" ADD CONSTRAINT "health_records_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "health_records" ADD CONSTRAINT "health_records_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "health_records" ADD CONSTRAINT "health_records_import_id_imports_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."imports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "device_readings_import_idx" ON "device_readings" USING btree ("import_id") WHERE "device_readings"."import_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "health_records_external_uq" ON "health_records" USING btree ("user_id","metric","source","external_id");--> statement-breakpoint
CREATE INDEX "health_records_user_start_idx" ON "health_records" USING btree ("user_id","metric","start_ts");--> statement-breakpoint
CREATE INDEX "health_records_device_idx" ON "health_records" USING btree ("device_id") WHERE "health_records"."device_id" is not null;--> statement-breakpoint
CREATE INDEX "health_records_import_idx" ON "health_records" USING btree ("import_id") WHERE "health_records"."import_id" is not null;
--> statement-breakpoint
-- Battery, charging, network and sensor values move off points, keeping their times (docs/adr/0022-fixes-readings-and-health.md).
INSERT INTO device_readings (track_id, ts, data, import_id, received_at)
SELECT track_id, ts, data, import_id, received_at
  FROM (SELECT track_id, ts, import_id, received_at,
               COALESCE(metrics, '{}'::jsonb)
                 || jsonb_strip_nulls(jsonb_build_object('batt', battery, 'chg', charging, 'net', network)) AS data
          FROM points
         WHERE battery IS NOT NULL OR charging IS NOT NULL OR network IS NOT NULL OR metrics IS NOT NULL) p
 WHERE data <> '{}'::jsonb;
--> statement-breakpoint
ALTER TABLE "points" DROP COLUMN "battery";--> statement-breakpoint
ALTER TABLE "points" DROP COLUMN "charging";--> statement-breakpoint
ALTER TABLE "points" DROP COLUMN "network";--> statement-breakpoint
ALTER TABLE "points" DROP COLUMN "metrics";
--> statement-breakpoint
ALTER TABLE "track_access" DROP CONSTRAINT "track_access_access_check";--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "share_fields" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "track_access" ADD COLUMN "fields" text[];--> statement-breakpoint
ALTER TABLE "track_access" DROP COLUMN "access";
