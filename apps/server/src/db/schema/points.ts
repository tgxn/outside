import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  jsonb,
  pgTable,
  primaryKey,
  real,
  smallint,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { pointGeom } from "../geo";
import { tstz } from "./common";
import { imports } from "./imports";
import { tracks } from "./tracks";

/**
 * Raw location fixes. Durable source of truth: processing never modifies these
 * (docs/adr/0006-durable-raw-data-and-versions.md). PK (track_id, ts) makes ingest idempotent.
 */
export const points = pgTable(
  "points",
  {
    trackId: uuid("track_id")
      .notNull()
      .references(() => tracks.id, { onDelete: "cascade" }),
    ts: tstz("ts").notNull(),
    geom: pointGeom("geom").notNull(),
    accuracy: real("accuracy"),
    altitude: real("altitude"),
    verticalAccuracy: real("vertical_accuracy"),
    speed: real("speed"),
    bearing: real("bearing"),
    source: text("source"),
    battery: smallint("battery"),
    charging: boolean("charging"),
    network: text("network"),
    activity: text("activity"),
    activityConfidence: smallint("activity_confidence"),
    metrics: jsonb("metrics").$type<Record<string, number>>(),
    importId: uuid("import_id").references(() => imports.id),
    receivedAt: tstz("received_at").notNull().defaultNow(),
    extra: jsonb("extra").$type<Record<string, unknown>>(),
  },
  (t) => [
    primaryKey({ columns: [t.trackId, t.ts] }),
    index("points_geom_gist").using("gist", t.geom),
    index("points_import_idx")
      .on(t.importId)
      .where(sql`${t.importId} is not null`),
  ],
);

export const activities = pgTable(
  "activities",
  {
    id: uuid("id").primaryKey(),
    trackId: uuid("track_id")
      .notNull()
      .references(() => tracks.id, { onDelete: "cascade" }),
    importId: uuid("import_id").references(() => imports.id),
    externalId: text("external_id"),
    name: text("name"),
    sport: text("sport").notNull().default("other"),
    startTs: tstz("start_ts").notNull(),
    endTs: tstz("end_ts").notNull(),
    distanceM: real("distance_m"),
    durationS: real("duration_s"),
    movingS: real("moving_s"),
    elevationGainM: real("elevation_gain_m"),
    stats: jsonb("stats").$type<Record<string, unknown>>(),
    sourceFile: text("source_file"),
  },
  (t) => [
    index("activities_track_start_idx").on(t.trackId, t.startTs),
    index("activities_import_idx")
      .on(t.importId)
      .where(sql`${t.importId} is not null`),
    // Re-importing the same workout is a no-op.
    uniqueIndex("activities_track_external_uq")
      .on(t.trackId, t.externalId)
      .where(sql`${t.externalId} is not null`),
  ],
);
