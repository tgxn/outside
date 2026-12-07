import { sql } from "drizzle-orm";
import { bigint, index, jsonb, pgSequence, pgTable, real, text, uuid } from "drizzle-orm/pg-core";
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

export const tagGroups = pgTable(
  "tag_groups",
  {
    ...syncColumns(),
    name: text("name").notNull(),
    color: text("color"),
  },
  (t) => [
    index("tag_groups_owner_seq_idx").on(t.ownerId, t.seq),
    index("tag_groups_import_idx")
      .on(t.importId)
      .where(sql`${t.importId} is not null`),
  ],
);

export const tags = pgTable(
  "tags",
  {
    ...syncColumns(),
    name: text("name").notNull(),
    color: text("color"),
    /** Marker for the list's places on maps (one of MARKER_ICONS); null = dot. */
    icon: text("icon"),
    groupId: uuid("group_id").references(() => tagGroups.id, { onDelete: "set null" }),
  },
  (t) => [
    index("tags_owner_seq_idx").on(t.ownerId, t.seq),
    index("tags_import_idx")
      .on(t.importId)
      .where(sql`${t.importId} is not null`),
  ],
);

export const places = pgTable(
  "places",
  {
    ...syncColumns(),
    name: text("name").notNull(),
    notes: text("notes"),
    geom: geometryCol("Geometry")("geom").notNull(),
    radiusM: real("radius_m").default(75),
    source: text("source").notNull().default("manual"),
    externalIds: jsonb("external_ids").$type<Record<string, string>>(),
    /** Everything the source said about the place, as it said it (imports keep all of it). */
    details: jsonb("details").$type<Record<string, unknown>>(),
    /** When the source says the place was saved, reviewed or labelled (not when it was imported). */
    sourceTs: tstz("source_ts"),
    tagIds: uuid("tag_ids")
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
  },
  (t) => [
    index("places_owner_seq_idx").on(t.ownerId, t.seq),
    index("places_import_idx")
      .on(t.importId)
      .where(sql`${t.importId} is not null`),
    index("places_geom_gist").using("gist", t.geom),
    index("places_tag_ids_gin").using("gin", t.tagIds),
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
    tagIds: uuid("tag_ids")
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
  },
  (t) => [
    index("notes_owner_seq_idx").on(t.ownerId, t.seq),
    index("notes_import_idx")
      .on(t.importId)
      .where(sql`${t.importId} is not null`),
    index("notes_geom_gist").using("gist", t.geom),
    index("notes_tag_ids_gin").using("gin", t.tagIds),
  ],
);
