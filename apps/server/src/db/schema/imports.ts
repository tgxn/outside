import { sql } from "drizzle-orm";
import { boolean, check, index, jsonb, pgTable, primaryKey, text, uuid } from "drizzle-orm/pg-core";
import { geometryCol } from "../geo";
import { tstz } from "./common";
import { tracks } from "./tracks";
import { users } from "./users";

export const imports = pgTable(
  "imports",
  {
    id: uuid("id").primaryKey(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    importerId: text("importer_id"),
    files: jsonb("files").$type<{ name: string; size: number; path: string; sha256: string }[]>().notNull(),
    status: text("status", {
      enum: ["uploaded", "analysing", "ready", "running", "done", "failed", "cancelled", "undone"],
    }).notNull(),
    analysis: jsonb("analysis").$type<object>(),
    options: jsonb("options").$type<object>(),
    progress: jsonb("progress").$type<object>(),
    stats: jsonb("stats").$type<object>(),
    error: text("error"),
    createdAt: tstz("created_at").notNull().defaultNow(),
    startedAt: tstz("started_at"),
    finishedAt: tstz("finished_at"),
  },
  (t) => [index("imports_owner_idx").on(t.ownerId, t.createdAt)],
);

export type ImportRow = typeof imports.$inferSelect;

export const layers = pgTable("layers", {
  id: uuid("id").primaryKey(),
  ownerId: uuid("owner_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  kind: text("kind", { enum: ["geojson", "raster"] }).notNull(),
  style: jsonb("style").$type<Record<string, unknown>>(),
  sourceUrl: text("source_url"),
  importId: uuid("import_id").references(() => imports.id),
  createdAt: tstz("created_at").notNull().defaultNow(),
});

export const layerFeatures = pgTable(
  "layer_features",
  {
    id: uuid("id").primaryKey(),
    layerId: uuid("layer_id")
      .notNull()
      .references(() => layers.id, { onDelete: "cascade" }),
    geom: geometryCol("Geometry")("geom").notNull(),
    properties: jsonb("properties").$type<Record<string, unknown>>(),
  },
  (t) => [index("layer_features_layer_idx").on(t.layerId), index("layer_features_geom_gist").using("gist", t.geom)],
);

export const integrations = pgTable(
  "integrations",
  {
    id: uuid("id").primaryKey(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["home-assistant", "mqtt"] }).notNull(),
    /** Secrets inside are AES-256-GCM encrypted with APP_SECRET. */
    config: jsonb("config").$type<Record<string, unknown>>().notNull(),
    enabled: boolean("enabled").notNull().default(true),
    status: jsonb("status").$type<Record<string, unknown>>(),
    createdAt: tstz("created_at").notNull().defaultNow(),
  },
  (t) => [check("integrations_kind_check", sql`${t.kind} in ('home-assistant', 'mqtt')`)],
);

export const integrationMappings = pgTable(
  "integration_mappings",
  {
    integrationId: uuid("integration_id")
      .notNull()
      .references(() => integrations.id, { onDelete: "cascade" }),
    externalKey: text("external_key").notNull(),
    trackId: uuid("track_id")
      .notNull()
      .references(() => tracks.id, { onDelete: "cascade" }),
    enabled: boolean("enabled").notNull().default(true),
  },
  (t) => [primaryKey({ columns: [t.integrationId, t.externalKey] })],
);
