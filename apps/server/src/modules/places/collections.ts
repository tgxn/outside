// Collections and folders (docs/adr/0018-tracks-and-collections.md). A collection is a `tags` row and a
// folder a `tag_groups` row: the names phones sync. Its points are the places and notes whose tag_ids
// hold it (shared between collections); its lines and areas are layer_features rows that belong to it.
import type {
  Collection,
  CollectionsResponse,
  Folder,
  GeoFeatureCollection,
  ItemStyle,
  MarkerIcon,
} from "@outside/shared";
import { MARKER_ICONS } from "@outside/shared";
import { Router } from "express";
import type { AppContext } from "../../context";
import { requireUser, userOf } from "../../http/auth";
import {
  type Body,
  bodyOf,
  COLOR_RE,
  idParam,
  optEnum,
  optNullableStr,
  optStr,
  queryStr,
  str,
  uuidField,
} from "../../lib/body";
import { badRequest, conflict, notFound } from "../../lib/errors";
import { isUuid, newId } from "../../lib/ids";
import { inTx, LIVE_TAG_IDS, MAX_FEATURES, parseStyle, styleProps, TOUCH } from "./common";

const COLLECTION_SELECT = `SELECT t.id, t.name, t.description, t.color, t.icon, t.style, t.system,
    t.group_id AS "groupId", g.name AS "groupName", t.import_id AS "importId", t.created_at AS "createdAt",
    (SELECT count(*)::int FROM places p WHERE p.owner_id = t.owner_id AND p.deleted_at IS NULL
        AND p.tag_ids @> ARRAY[t.id]) AS "placeCount",
    (SELECT count(*)::int FROM notes n WHERE n.owner_id = t.owner_id AND n.deleted_at IS NULL
        AND n.tag_ids @> ARRAY[t.id]) AS "noteCount",
    (SELECT count(*)::int FROM layer_features f WHERE f.tag_id = t.id AND ST_Dimension(f.geom) = 1) AS "lineCount",
    (SELECT count(*)::int FROM layer_features f WHERE f.tag_id = t.id AND ST_Dimension(f.geom) = 2) AS "areaCount"
  FROM tags t LEFT JOIN tag_groups g ON g.id = t.group_id`;

const FOLDER_SELECT = `SELECT g.id, g.name, g.color,
    (SELECT count(*)::int FROM tags t WHERE t.group_id = g.id AND t.deleted_at IS NULL) AS "mapCount",
    (SELECT count(*)::int FROM places p WHERE p.owner_id = g.owner_id AND p.deleted_at IS NULL
        AND p.tag_ids && ARRAY(SELECT id FROM tags WHERE group_id = g.id AND deleted_at IS NULL)) AS "placeCount"
  FROM tag_groups g`;

type CollectionDbRow = Omit<Collection, "createdAt"> & { createdAt: Date };
const toCollection = (r: CollectionDbRow): Collection => ({ ...r, createdAt: r.createdAt.getTime() });

const optColor = (b: Body) => optNullableStr(b, "color", { pattern: COLOR_RE });

function optIcon(b: Body): MarkerIcon | null | undefined {
  return b.icon === null ? null : optEnum(b, "icon", MARKER_ICONS);
}

/** A collection's own default style holds size, opacity and width; colour and icon are columns. */
const optTagStyle = (b: Body) => parseStyle(b.style, ["size", "opacity", "width"]);

type Geometry = GeoFeatureCollection["features"][number]["geometry"];
type Feature = GeoFeatureCollection["features"][number];

interface PlaceGeoRow {
  id: string;
  geom: string;
  name: string;
  notes: string | null;
  source: string;
  tagIds: string[];
  style: ItemStyle | null;
  ts: Date | null;
  createdAt: Date;
}

interface NoteGeoRow {
  id: string;
  geom: string;
  title: string | null;
  body: string | null;
  tagIds: string[];
  style: ItemStyle | null;
  ts: Date;
  createdAt: Date;
}

const PLACE_GEO = `SELECT p.id, ST_AsGeoJSON(p.geom, 6) AS geom, p.name, p.notes, p.source, p.style,
    p.source_ts AS ts, p.created_at AS "createdAt", ${LIVE_TAG_IDS("p.tag_ids")} AS "tagIds"
  FROM places p`;

const NOTE_GEO = `SELECT n.id, ST_AsGeoJSON(n.geom, 6) AS geom, n.title, n.body, n.style, n.ts,
    n.created_at AS "createdAt", ${LIVE_TAG_IDS("n.tag_ids")} AS "tagIds"
  FROM notes n`;

/** A place as a map feature: what popups and the side list need, and its own style. */
export function placeFeature(p: PlaceGeoRow): Feature {
  return {
    type: "Feature",
    id: p.id,
    geometry: JSON.parse(p.geom) as Geometry,
    properties: {
      kind: "place",
      id: p.id,
      tagIds: p.tagIds,
      name: p.name,
      description: p.notes ?? undefined,
      source: p.source,
      ...(p.ts ? { ts: p.ts.getTime() } : {}),
      createdAt: p.createdAt.getTime(),
      ...styleProps(p.style),
    },
  };
}

export function noteFeature(n: NoteGeoRow): Feature {
  return {
    type: "Feature",
    id: n.id,
    geometry: JSON.parse(n.geom) as Geometry,
    properties: {
      kind: "note",
      id: n.id,
      tagIds: n.tagIds,
      name: n.title || "Note",
      title: n.title ?? undefined,
      description: n.body ?? undefined,
      ts: n.ts.getTime(),
      createdAt: n.createdAt.getTime(),
      ...styleProps(n.style),
    },
  };
}

export function collectionRoutes(ctx: AppContext): Router {
  const r = Router();

  async function getCollection(ownerId: string, id: string): Promise<Collection> {
    const { rows } = await ctx.pool.query<CollectionDbRow>(
      `${COLLECTION_SELECT} WHERE t.id = $1 AND t.owner_id = $2 AND t.deleted_at IS NULL`,
      [id, ownerId],
    );
    if (!rows[0]) throw notFound("Collection");
    return toCollection(rows[0]);
  }

  async function getFolder(ownerId: string, id: string): Promise<Folder> {
    const { rows } = await ctx.pool.query<Folder>(
      `${FOLDER_SELECT} WHERE g.id = $1 AND g.owner_id = $2 AND g.deleted_at IS NULL`,
      [id, ownerId],
    );
    if (!rows[0]) throw notFound("Folder");
    return rows[0];
  }

  async function checkFolder(ownerId: string, id: string | null | undefined): Promise<void> {
    if (id) await getFolder(ownerId, id);
  }

  /** Two collections with one name in one folder only confuse; names compare without case. */
  async function checkName(ownerId: string, name: string, groupId: string | null, except?: string) {
    const { rows } = await ctx.pool.query(
      `SELECT 1 FROM tags WHERE owner_id = $1 AND deleted_at IS NULL AND lower(name) = lower($2)
          AND group_id IS NOT DISTINCT FROM $3 AND id IS DISTINCT FROM $4 LIMIT 1`,
      [ownerId, name, groupId, except ?? null],
    );
    if (rows.length) throw conflict(`There's already a collection called “${name}” there`);
  }

  // ---------- collections ----------

  /** Every collection and folder, with what's in them. */
  r.get("/tags", requireUser, async (req, res) => {
    const user = userOf(req);
    const [maps, folders, sources] = await Promise.all([
      ctx.pool.query<CollectionDbRow>(
        `${COLLECTION_SELECT} WHERE t.owner_id = $1 AND t.deleted_at IS NULL
          ORDER BY g.name NULLS FIRST, t.system IS NULL, lower(t.name)`,
        [user.id],
      ),
      ctx.pool.query<Folder>(`${FOLDER_SELECT} WHERE g.owner_id = $1 AND g.deleted_at IS NULL ORDER BY lower(g.name)`, [
        user.id,
      ]),
      ctx.pool.query<{ source: string; count: number }>(
        `SELECT source, count(*)::int AS count FROM places WHERE owner_id = $1 AND deleted_at IS NULL
          GROUP BY 1 ORDER BY 2 DESC`,
        [user.id],
      ),
    ]);
    const body: CollectionsResponse = {
      folders: folders.rows,
      collections: maps.rows.map(toCollection),
      placeSources: sources.rows,
    };
    res.json(body);
  });

  /** One collection's points, lines and areas, each with its own style where it has one. */
  r.get("/tags/:id/geojson", requireUser, async (req, res) => {
    const user = userOf(req);
    const id = idParam(req, "id", "Collection");
    await getCollection(user.id, id);
    const [places, notes, features] = await Promise.all([
      ctx.pool.query<PlaceGeoRow>(
        `${PLACE_GEO} WHERE p.owner_id = $1 AND p.deleted_at IS NULL AND p.tag_ids @> ARRAY[$2::uuid] LIMIT $3`,
        [user.id, id, MAX_FEATURES],
      ),
      ctx.pool.query<NoteGeoRow>(
        `${NOTE_GEO} WHERE n.owner_id = $1 AND n.deleted_at IS NULL AND n.tag_ids @> ARRAY[$2::uuid] LIMIT $3`,
        [user.id, id, MAX_FEATURES],
      ),
      ctx.pool.query<{
        id: string;
        geom: string;
        properties: Record<string, unknown> | null;
        style: ItemStyle | null;
        createdAt: Date;
      }>(
        `SELECT id, ST_AsGeoJSON(geom, 6) AS geom, properties, style, created_at AS "createdAt"
           FROM layer_features WHERE tag_id = $1 ORDER BY created_at, id LIMIT $2`,
        [id, MAX_FEATURES],
      ),
    ]);
    const body: GeoFeatureCollection = {
      type: "FeatureCollection",
      features: [
        ...places.rows.map(placeFeature),
        ...notes.rows.map(noteFeature),
        ...features.rows.map((f): Feature => ({
          type: "Feature",
          id: f.id,
          geometry: JSON.parse(f.geom) as Geometry,
          // The source's own properties (rule 12), then ours.
          properties: {
            ...(f.properties ?? {}),
            kind: "feature",
            id: f.id,
            tagId: id,
            createdAt: f.createdAt.getTime(),
            ...styleProps(f.style),
          },
        })),
      ],
    };
    res.json(body);
  });

  /** One place or note as GeoJSON (the map's `?place=` and `?note=`). */
  r.get("/places", requireUser, async (req, res) => {
    const user = userOf(req);
    const place = queryStr(req, "place");
    const note = queryStr(req, "note");
    if (!place && !note) throw badRequest("Ask for a place or a note");
    for (const v of [place, note]) if (v !== undefined && !isUuid(v)) throw badRequest("Invalid id");
    const features: Feature[] = [];
    if (place) {
      const { rows } = await ctx.pool.query<PlaceGeoRow>(
        `${PLACE_GEO} WHERE p.id = $1 AND p.owner_id = $2 AND p.deleted_at IS NULL`,
        [place, user.id],
      );
      features.push(...rows.map(placeFeature));
    }
    if (note) {
      const { rows } = await ctx.pool.query<NoteGeoRow>(
        `${NOTE_GEO} WHERE n.id = $1 AND n.owner_id = $2 AND n.deleted_at IS NULL`,
        [note, user.id],
      );
      features.push(...rows.map(noteFeature));
    }
    const body: GeoFeatureCollection = { type: "FeatureCollection", features };
    res.json(body);
  });

  r.post("/tags", requireUser, async (req, res) => {
    const user = userOf(req);
    const b = bodyOf(req);
    const name = str(b, "name", { min: 1, max: 100 });
    const groupId = b.groupId == null ? null : uuidField(b, "groupId");
    await checkFolder(user.id, groupId);
    await checkName(user.id, name, groupId);
    const style = optTagStyle(b);
    const id = newId();
    await ctx.pool.query(
      `INSERT INTO tags (id, owner_id, updated_at, name, description, color, icon, style, group_id)
       VALUES ($1, $2, now(), $3, $4, $5, $6, $7::jsonb, $8)`,
      [
        id,
        user.id,
        name,
        optNullableStr(b, "description", { max: 10_000 }) ?? null,
        optColor(b) ?? null,
        optIcon(b) ?? null,
        style ? JSON.stringify(style) : null,
        groupId,
      ],
    );
    res.status(201).json(await getCollection(user.id, id));
  });

  r.patch("/tags/:id", requireUser, async (req, res) => {
    const user = userOf(req);
    const id = idParam(req, "id", "Collection");
    const tag = await getCollection(user.id, id);
    const b = bodyOf(req);
    const sets: string[] = [];
    const params: unknown[] = [id, user.id];
    const set = (col: string, v: unknown) => {
      params.push(v);
      sets.push(`${col} = $${params.length}`);
    };
    const name = optStr(b, "name", { min: 1, max: 100 });
    const groupId = b.groupId === null ? null : b.groupId === undefined ? undefined : uuidField(b, "groupId");
    if (groupId !== undefined) await checkFolder(user.id, groupId);
    if (name !== undefined || groupId !== undefined)
      await checkName(user.id, name ?? tag.name, groupId === undefined ? tag.groupId : groupId, id);
    if (name !== undefined) set("name", name);
    if (groupId !== undefined) set("group_id", groupId);
    const description = optNullableStr(b, "description", { max: 10_000 });
    if (description !== undefined) set("description", description);
    const color = optColor(b);
    if (color !== undefined) set("color", color);
    const icon = optIcon(b);
    if (icon !== undefined) set("icon", icon);
    const style = optTagStyle(b);
    if (style !== undefined) {
      params.push(style === null ? null : JSON.stringify(style));
      sets.push(`style = $${params.length}::jsonb`);
    }
    if (sets.length > 0)
      await ctx.pool.query(`UPDATE tags SET ${sets.join(", ")}, ${TOUCH} WHERE id = $1 AND owner_id = $2`, params);
    res.json(await getCollection(user.id, id));
  });

  /** The collection goes, with its lines and areas; its places and notes stay (in their other collections). */
  r.delete("/tags/:id", requireUser, async (req, res) => {
    const user = userOf(req);
    const id = idParam(req, "id", "Collection");
    const tag = await getCollection(user.id, id);
    if (tag.system) throw conflict(`“${tag.name}” can't be deleted`);
    await inTx(ctx, async (c) => {
      for (const table of ["places", "notes"])
        await c.query(
          `UPDATE ${table} SET tag_ids = array_remove(tag_ids, $2::uuid), ${TOUCH}
            WHERE owner_id = $1 AND tag_ids @> ARRAY[$2::uuid]`,
          [user.id, id],
        );
      await c.query("DELETE FROM layer_features WHERE tag_id = $1", [id]);
      await c.query(`UPDATE tags SET deleted_at = now(), ${TOUCH} WHERE id = $1`, [id]);
    });
    res.status(204).end();
  });

  /** Merge this collection into another: its points join `into`, its lines and areas move there, and it's deleted. */
  r.post("/tags/:id/merge", requireUser, async (req, res) => {
    const user = userOf(req);
    const id = idParam(req, "id", "Collection");
    const into = uuidField(bodyOf(req), "into");
    if (into === id) throw badRequest("Can't merge a collection into itself");
    const tag = await getCollection(user.id, id);
    if (tag.system) throw conflict(`“${tag.name}” can't be merged away; merge others into it instead`);
    await getCollection(user.id, into);
    await inTx(ctx, async (c) => {
      for (const table of ["places", "notes"])
        await c.query(
          `UPDATE ${table}
              SET tag_ids = ARRAY(SELECT DISTINCT unnest(array_remove(tag_ids, $2::uuid) || ARRAY[$3::uuid])), ${TOUCH}
            WHERE owner_id = $1 AND tag_ids @> ARRAY[$2::uuid]`,
          [user.id, id, into],
        );
      await c.query("UPDATE layer_features SET tag_id = $2 WHERE tag_id = $1", [id, into]);
      await c.query(`UPDATE tags SET deleted_at = now(), ${TOUCH} WHERE id = $1`, [id]);
    });
    res.json(await getCollection(user.id, into));
  });

  // ---------- folders (tag groups) ----------

  r.post("/tag-groups", requireUser, async (req, res) => {
    const user = userOf(req);
    const b = bodyOf(req);
    const id = newId();
    await ctx.pool.query(
      "INSERT INTO tag_groups (id, owner_id, updated_at, name, color) VALUES ($1, $2, now(), $3, $4)",
      [id, user.id, str(b, "name", { min: 1, max: 100 }), optColor(b) ?? null],
    );
    res.status(201).json(await getFolder(user.id, id));
  });

  r.patch("/tag-groups/:id", requireUser, async (req, res) => {
    const user = userOf(req);
    const id = idParam(req, "id", "Folder");
    await getFolder(user.id, id);
    const b = bodyOf(req);
    const name = optStr(b, "name", { min: 1, max: 100 });
    const color = optColor(b);
    if (name !== undefined || color !== undefined)
      await ctx.pool.query(
        `UPDATE tag_groups SET name = COALESCE($3, name), color = CASE WHEN $4 THEN $5 ELSE color END, ${TOUCH}
          WHERE id = $1 AND owner_id = $2`,
        [id, user.id, name ?? null, color !== undefined, color ?? null],
      );
    res.json(await getFolder(user.id, id));
  });

  /** The folder goes; its collections stay, outside any folder. */
  r.delete("/tag-groups/:id", requireUser, async (req, res) => {
    const user = userOf(req);
    const id = idParam(req, "id", "Folder");
    await getFolder(user.id, id);
    await inTx(ctx, async (c) => {
      await c.query(`UPDATE tags SET group_id = NULL, ${TOUCH} WHERE owner_id = $1 AND group_id = $2`, [user.id, id]);
      await c.query(`UPDATE tag_groups SET deleted_at = now(), ${TOUCH} WHERE id = $1`, [id]);
    });
    res.status(204).end();
  });

  return r;
}
