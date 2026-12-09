import { sql } from "drizzle-orm";
import { DEFAULT_PLACE_RADIUS_M, type ItemStyle } from "@outside/shared";
import { bigint, index, jsonb, pgSequence, pgTable, real, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { geometryCol, pointGeom } from "../geo";
import { tstz } from "./common";
import { imports } from "./imports";
import { users } from "./users";

// Offline-syncable user content (docs/adr/0012-offline-sync-lww.md).
// id is client-generated UUIDv7; updated_at is the client's edit time (LWW);
// seq is re-assigned from sync_seq on every write and is the pull cursor.

export const syncSeq = pgSequence("sync_seq");

const syncColumns = () => ({
  id: uuid("id").primaryKey(),
  ownerId: uuid("owner_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  createdAt: tstz("created_at").notNull().defaultNow(),
  updatedAt: tstz("updated_at").notNull(),
  deletedAt: tstz("deleted_at"),
  seq: bigint("seq", { mode: "number" })
    .notNull()
    .default(sql`nextval('sync_seq')`),
  /** Set when an import created the row, so undoing the import can remove it. */
  importId: uuid("import_id").references(() => imports.id),
});

/** A folder of collections (one level). */
export const folders = pgTable(
  "folders",
  {
    ...syncColumns(),
    name: text("name").notNull(),
    color: text("color"),
  },
  (t) => [
    index("folders_owner_seq_idx").on(t.ownerId, t.seq),
    index("folders_import_idx")
      .on(t.importId)
      .where(sql`${t.importId} is not null`),
  ],
);

/** A collection: places and notes (by membership, shared), lines and areas (its own). */
export const collections = pgTable(
  "collections",
  {
    ...syncColumns(),
    name: text("name").notNull(),
    color: text("color"),
    /** Default marker for the collection's points (one of MARKER_ICONS); null = dot. */
    icon: text("icon"),
    folderId: uuid("folder_id").references(() => folders.id, { onDelete: "set null" }),
    description: text("description"),
    /** The rest of the collection's default style (size, opacity, width); colour and icon are columns. */
    style: jsonb("style").$type<ItemStyle>(),
    /** A collection the app made and relies on: `my-places` (one per owner, can't be deleted). */
    system: text("system"),
  },
  (t) => [
    index("collections_owner_seq_idx").on(t.ownerId, t.seq),
    index("collections_import_idx")
      .on(t.importId)
      .where(sql`${t.importId} is not null`),
    uniqueIndex("collections_my_places_uq")
      .on(t.ownerId)
      .where(sql`${t.system} = 'my-places' and ${t.deletedAt} is null`),
  ],
);

export const places = pgTable(
  "places",
  {
    ...syncColumns(),
    name: text("name").notNull(),
    notes: text("notes"),
    geom: geometryCol("Geometry")("geom").notNull(),
    radiusM: real("radius_m").default(DEFAULT_PLACE_RADIUS_M),
    source: text("source").notNull().default("manual"),
    externalIds: jsonb("external_ids").$type<Record<string, string>>(),
    /** Everything the source said about the place, as it said it (imports keep all of it). */
    details: jsonb("details").$type<Record<string, unknown>>(),
    /** When the source says the place was saved, reviewed or labelled (not when it was imported). */
    sourceTs: tstz("source_ts"),
    /** The collections it's in. */
    collectionIds: uuid("collection_ids")
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    /** The marker's own style; anything unset follows its collection. */
    style: jsonb("style").$type<ItemStyle>(),
  },
  (t) => [
    index("places_owner_seq_idx").on(t.ownerId, t.seq),
    index("places_import_idx")
      .on(t.importId)
      .where(sql`${t.importId} is not null`),
    index("places_geom_gist").using("gist", t.geom),
    index("places_collection_ids_gin").using("gin", t.collectionIds),
  ],
);

export const notes = pgTable(
  "notes",
  {
    ...syncColumns(),
    ts: tstz("ts").notNull(),
    geom: pointGeom("geom").notNull(),
    title: text("title"),
    body: text("body"),
    placeId: uuid("place_id").references(() => places.id, { onDelete: "set null" }),
    /** The collections it's in. */
    collectionIds: uuid("collection_ids")
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    /** The marker's own style; anything unset follows its collection. */
    style: jsonb("style").$type<ItemStyle>(),
  },
  (t) => [
    index("notes_owner_seq_idx").on(t.ownerId, t.seq),
    index("notes_import_idx")
      .on(t.importId)
      .where(sql`${t.importId} is not null`),
    index("notes_geom_gist").using("gist", t.geom),
    index("notes_collection_ids_gin").using("gin", t.collectionIds),
  ],
);

/** A collection's lines and areas (its points are places). Not synced to phones. */
export const collectionFeatures = pgTable(
  "collection_features",
  {
    id: uuid("id").primaryKey(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** The collection it belongs to (lines and areas belong to exactly one). */
    collectionId: uuid("collection_id")
      .notNull()
      .references(() => collections.id, { onDelete: "cascade" }),
    geom: geometryCol("Geometry")("geom").notNull(),
    /** Everything the source said about the feature (imports keep all of it). */
    properties: jsonb("properties").$type<Record<string, unknown>>(),
    /** The feature's own style; anything unset follows its collection. */
    style: jsonb("style").$type<ItemStyle>(),
    importId: uuid("import_id").references(() => imports.id),
    createdAt: tstz("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("collection_features_collection_idx").on(t.collectionId),
    index("collection_features_import_idx")
      .on(t.importId)
      .where(sql`${t.importId} is not null`),
    index("collection_features_geom_gist").using("gist", t.geom),
  ],
);
