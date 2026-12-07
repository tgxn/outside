import type { MapItemStyle } from "@outside/shared";
import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { tstz } from "./common";
import { imports } from "./imports";
import { users } from "./users";

// Maps are named collections of references to library content (docs/adr/0014-maps-as-collections.md).

export const MAP_ITEM_KINDS = ["track", "segments", "layer", "tag", "tag_group", "place", "own_content"] as const;

export const maps = pgTable(
  "maps",
  {
    id: uuid("id").primaryKey(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    kind: text("kind", { enum: ["personal", "standard"] })
      .notNull()
      .default("standard"),
    theme: text("theme"),
    view: jsonb("view").$type<{ bbox?: [number, number, number, number] }>(),
    /** Created by an import (undo deletes it). */
    importId: uuid("import_id").references(() => imports.id),
    createdAt: tstz("created_at").notNull().defaultNow(),
    updatedAt: tstz("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("maps_owner_idx").on(t.ownerId),
    uniqueIndex("maps_one_personal_uq")
      .on(t.ownerId)
      .where(sql`${t.kind} = 'personal'`),
    check("maps_kind_check", sql`${t.kind} in ('personal', 'standard')`),
  ],
);

export const mapItems = pgTable(
  "map_items",
  {
    id: uuid("id").primaryKey(),
    mapId: uuid("map_id")
      .notNull()
      .references(() => maps.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: MAP_ITEM_KINDS }).notNull(),
    /** Polymorphic: a track, layer, tag, tag group or place id (null for own_content). */
    refId: uuid("ref_id"),
    params: jsonb("params").$type<Record<string, unknown>>(),
    visible: boolean("visible").notNull().default(true),
    sort: integer("sort").notNull().default(0),
    label: text("label"),
    style: jsonb("style").$type<MapItemStyle>(),
  },
  (t) => [
    index("map_items_map_idx").on(t.mapId, t.sort),
    index("map_items_ref_idx").on(t.refId),
    check("map_items_kind_check", sql`${t.kind} in (${sql.raw(MAP_ITEM_KINDS.map((k) => `'${k}'`).join(", "))})`),
  ],
);

export type MapRow = typeof maps.$inferSelect;
export type MapItemRow = typeof mapItems.$inferSelect;
