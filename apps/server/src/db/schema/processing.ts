import type { ProcessingConfig } from "@outside/shared";
import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  real,
  smallint,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { geometryCol, pointGeom } from "../geo";
import { tstz } from "./common";
import { places } from "./content";
import { imports } from "./imports";
import { tracks } from "./tracks";
import { users } from "./users";

// Processing output (docs/09-processing.md). Populated from build-order step 4 onwards.

export const trackVersions = pgTable(
  "track_versions",
  {
    id: uuid("id").primaryKey(),
    trackId: uuid("track_id")
      .notNull()
      .references(() => tracks.id, { onDelete: "cascade" }),
    config: jsonb("config").$type<ProcessingConfig>().notNull(),
    processingRev: integer("processing_rev").notNull(),
    pipelineVersion: text("pipeline_version").notNull(),
    status: text("status", { enum: ["building", "ready", "failed", "superseded"] }).notNull(),
    rangeFrom: tstz("range_from"),
    rangeTo: tstz("range_to"),
    stats: jsonb("stats").$type<Record<string, unknown>>(),
    createdAt: tstz("created_at").notNull().defaultNow(),
    finishedAt: tstz("finished_at"),
  },
  (t) => [
    index("track_versions_track_idx").on(t.trackId),
    check("track_versions_status_check", sql`${t.status} in ('building', 'ready', 'failed', 'superseded')`),
  ],
);

export const processedPoints = pgTable(
  "processed_points",
  {
    versionId: uuid("version_id")
      .notNull()
      .references(() => trackVersions.id, { onDelete: "cascade" }),
    ts: tstz("ts").notNull(),
    geom: pointGeom("geom").notNull(),
    accuracy: real("accuracy"),
    speed: real("speed"),
    bearing: real("bearing"),
    state: text("state", { enum: ["moving", "stationary"] }).notNull(),
    segmentId: uuid("segment_id"),
  },
  (t) => [primaryKey({ columns: [t.versionId, t.ts] }), index("processed_points_geom_gist").using("gist", t.geom)],
);

export const pointFlags = pgTable(
  "point_flags",
  {
    versionId: uuid("version_id")
      .notNull()
      .references(() => trackVersions.id, { onDelete: "cascade" }),
    ts: tstz("ts").notNull(),
    stage: text("stage").notNull(),
    flag: text("flag").notNull(),
    detail: jsonb("detail").$type<Record<string, unknown>>(),
  },
  (t) => [primaryKey({ columns: [t.versionId, t.ts, t.stage] })],
);

export const trackOverrides = pgTable(
  "track_overrides",
  {
    id: uuid("id").primaryKey(),
    trackId: uuid("track_id")
      .notNull()
      .references(() => tracks.id, { onDelete: "cascade" }),
    fromTs: tstz("from_ts").notNull(),
    toTs: tstz("to_ts").notNull(),
    action: text("action", { enum: ["exclude", "include"] }).notNull(),
    note: text("note"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: tstz("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("track_overrides_track_idx").on(t.trackId, t.fromTs),
    check("track_overrides_action_check", sql`${t.action} in ('exclude', 'include')`),
  ],
);

export const segments = pgTable(
  "segments",
  {
    id: uuid("id").primaryKey(),
    trackId: uuid("track_id")
      .notNull()
      .references(() => tracks.id, { onDelete: "cascade" }),
    versionId: uuid("version_id").references(() => trackVersions.id, { onDelete: "cascade" }),
    source: text("source", { enum: ["pipeline", "google", "manual"] }).notNull(),
    kind: text("kind", { enum: ["stay", "move"] }).notNull(),
    startTs: tstz("start_ts").notNull(),
    endTs: tstz("end_ts").notNull(),
    geom: geometryCol("Geometry")("geom"),
    mode: text("mode"),
    modeConfidence: real("mode_confidence"),
    distanceM: real("distance_m"),
    placeId: uuid("place_id").references(() => places.id, { onDelete: "set null" }),
    importId: uuid("import_id").references(() => imports.id),
    stats: jsonb("stats").$type<Record<string, unknown>>(),
  },
  (t) => [
    index("segments_track_start_idx").on(t.trackId, t.startTs),
    index("segments_version_idx").on(t.versionId),
    index("segments_import_idx")
      .on(t.importId)
      .where(sql`${t.importId} is not null`),
    // Imported (Google) segments are de-duplicated by when they start, so a re-import is a no-op.
    uniqueIndex("segments_google_uq")
      .on(t.trackId, t.kind, t.startTs)
      .where(sql`${t.source} = 'google'`),
  ],
);

/** One row per track/version/local day with simplified lines at three LODs (M = epoch ms). */
export const trackDays = pgTable(
  "track_days",
  {
    trackId: uuid("track_id")
      .notNull()
      .references(() => tracks.id, { onDelete: "cascade" }),
    versionId: uuid("version_id")
      .notNull()
      .references(() => trackVersions.id, { onDelete: "cascade" }),
    day: date("day", { mode: "string" }).notNull(),
    startTs: tstz("start_ts").notNull(),
    endTs: tstz("end_ts").notNull(),
    pointCount: integer("point_count").notNull(),
    distanceM: real("distance_m").notNull().default(0),
    movingS: real("moving_s").notNull().default(0),
    bbox: geometryCol("Polygon")("bbox"),
    lineHi: geometryCol("MultiLineStringM")("line_hi"),
    lineMid: geometryCol("MultiLineStringM")("line_mid"),
    lineLo: geometryCol("MultiLineStringM")("line_lo"),
    modes: jsonb("modes").$type<Record<string, { m: number; s: number }>>(),
  },
  (t) => [
    primaryKey({ columns: [t.trackId, t.versionId, t.day] }),
    index("track_days_bbox_gist").using("gist", t.bbox),
  ],
);

/** Monthly H3 aggregates for heatmap (res 7) and fog of war (res 9). */
export const cellMonths = pgTable(
  "cell_months",
  {
    trackId: uuid("track_id")
      .notNull()
      .references(() => tracks.id, { onDelete: "cascade" }),
    versionId: uuid("version_id")
      .notNull()
      .references(() => trackVersions.id, { onDelete: "cascade" }),
    month: date("month", { mode: "string" }).notNull(),
    res: smallint("res").notNull(),
    cell: bigint("cell", { mode: "bigint" }).notNull(),
    center: pointGeom("center").notNull(),
    hits: integer("hits").notNull(),
    firstTs: tstz("first_ts").notNull(),
    lastTs: tstz("last_ts").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.trackId, t.versionId, t.month, t.res, t.cell] }),
    index("cell_months_center_gist").using("gist", t.center),
  ],
);
