import type { DeviceConfig, DeviceStatus, ProcessingConfig } from "@outside/shared";
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uuid,
} from "drizzle-orm/pg-core";
import { tstz } from "./common";
import { trackVersions } from "./processing";
import { users } from "./users";

export const tracks = pgTable(
  "tracks",
  {
    id: uuid("id").primaryKey(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    sourceType: text("source_type", { enum: ["phone", "import", "ha", "vehicle", "watch", "manual"] }).notNull(),
    /** The import source this track was created from (informational; lookups use track_origins). */
    originKey: text("origin_key"),
    color: text("color").notNull(),
    icon: text("icon"),
    processing: jsonb("processing").$type<ProcessingConfig>().notNull(),
    processingRev: integer("processing_rev").notNull().default(1),
    activeVersionId: uuid("active_version_id").references((): AnyPgColumn => trackVersions.id, {
      onDelete: "set null",
    }),
    haPublish: boolean("ha_publish").notNull().default(false),
    pointCount: bigint("point_count", { mode: "number" }).notNull().default(0),
    firstTs: tstz("first_ts"),
    lastTs: tstz("last_ts"),
    createdAt: tstz("created_at").notNull().defaultNow(),
    updatedAt: tstz("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("tracks_owner_idx").on(t.ownerId),
    check("tracks_source_type_check", sql`${t.sourceType} in ('phone', 'import', 'ha', 'vehicle', 'watch', 'manual')`),
  ],
);

/**
 * Import source keys (e.g. "google:deviceTag:123") that land on a track. Several keys can share a
 * track when an import groups sources that hand off (docs/adr/0015-import-source-grouping.md).
 */
export const trackOrigins = pgTable(
  "track_origins",
  {
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    originKey: text("origin_key").notNull(),
    trackId: uuid("track_id")
      .notNull()
      .references(() => tracks.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.ownerId, t.originKey] }), index("track_origins_track_idx").on(t.trackId)],
);

/** Who else can see a track. Read-only, always (docs/adr/0023-read-only-shares.md). */
export const trackAccess = pgTable(
  "track_access",
  {
    trackId: uuid("track_id")
      .notNull()
      .references(() => tracks.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** What this share shows besides the basics; NULL follows the owner's `share_fields`. */
    fields: text("fields").array(),
  },
  (t) => [primaryKey({ columns: [t.trackId, t.userId] }), index("track_access_user_idx").on(t.userId)],
);

/**
 * A device (phone) owns exactly one track, created with it and named after it (1:1, UNIQUE track_id).
 * Deleting the track deletes the device; deleting the device keeps the track (its data is durable).
 * token_hash is NULL until the device is paired, and again after it is revoked. Re-pairing issues a
 * new token for the same device, so a reinstall or replacement phone keeps logging to the same track.
 */
export const devices = pgTable(
  "devices",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    platform: text("platform"),
    trackId: uuid("track_id")
      .notNull()
      .unique()
      .references(() => tracks.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").unique(),
    config: jsonb("config").$type<DeviceConfig>().notNull(),
    configRev: integer("config_rev").notNull().default(1),
    pairedAt: tstz("paired_at"),
    lastSeenAt: tstz("last_seen_at"),
    lastStatus: jsonb("last_status").$type<DeviceStatus>(),
    createdAt: tstz("created_at").notNull().defaultNow(),
    revokedAt: tstz("revoked_at"),
  },
  (t) => [index("devices_user_idx").on(t.userId)],
);

export type TrackRow = typeof tracks.$inferSelect;
export type DeviceRow = typeof devices.$inferSelect;
