// Places in collections, for the web (docs/adr/0018-tracks-and-collections.md). A place is a collection's
// point; it can be in several collections (collection_ids). Phones edit the same rows through /sync, so every
// write here sets updated_at = now() and a new seq: phones pull it, and the last write wins
// (docs/adr/0012-offline-sync-lww.md). Collections themselves: ./collections.ts.
import type { ItemStyle, PlaceDetail, PlaceListResponse, PlaceRow } from "@outside/shared";
import { type Request, Router } from "express";
import type { AppContext } from "../../context";
import { requireUser, userOf } from "../../http/auth";
import { bodyOf, idParam, optNullableStr, optStr, queryInt, queryStr, str } from "../../lib/body";
import { badRequest, notFound } from "../../lib/errors";
import { isUuid, newId } from "../../lib/ids";
import {
  checkCollections,
  coord,
  idList,
  like,
  LIVE_COLLECTION_IDS,
  MAX_BULK,
  myPlacesId,
  parseStyle,
  setTags,
  TOUCH,
} from "./common";

/** Imported visited places: thousands of them, so the list only shows them when asked. */
const VISITED = "google-visit";

const PLACE_COLS = `p.id, p.name, p.notes, p.source, p.style, p.source_ts AS ts,
  p.created_at AS "createdAt", p.updated_at AS "updatedAt",
  ST_Y(ST_PointOnSurface(p.geom)) AS lat, ST_X(ST_PointOnSurface(p.geom)) AS lon,
  ${LIVE_COLLECTION_IDS("p.collection_ids")} AS "collectionIds"`;

type PlaceDbRow = Omit<PlaceRow, "updatedAt" | "createdAt" | "ts"> & {
  updatedAt: Date;
  createdAt: Date;
  ts: Date | null;
};
const toPlace = (r: PlaceDbRow): PlaceRow => ({
  ...r,
  ts: r.ts?.getTime() ?? null,
  createdAt: r.createdAt.getTime(),
  updatedAt: r.updatedAt.getTime(),
});

export function placesRoutes(ctx: AppContext): Router {
  const r = Router();

  async function getPlace(ownerId: string, id: string): Promise<PlaceRow> {
    const { rows } = await ctx.pool.query<PlaceDbRow>(
      `SELECT ${PLACE_COLS} FROM places p WHERE p.id = $1 AND p.owner_id = $2 AND p.deleted_at IS NULL`,
      [id, ownerId],
    );
    if (!rows[0]) throw notFound("Place");
    return toPlace(rows[0]);
  }

  /** The collections page: search and filters, paged. Visited places only when `source` asks for them. */
  r.get("/places/list", requireUser, async (req: Request, res) => {
    const user = userOf(req);
    const where = ["p.owner_id = $1", "p.deleted_at IS NULL"];
    const params: unknown[] = [user.id];
    const add = (sql: string, v: unknown) => {
      params.push(v);
      where.push(sql.replaceAll("?", `$${params.length}`));
    };
    const q = queryStr(req, "q")?.trim();
    const collection = queryStr(req, "collection");
    const folder = queryStr(req, "folder");
    const source = queryStr(req, "source");
    if (q) add("(p.name ILIKE ? OR p.notes ILIKE ?)", like(q));
    if (collection === "none")
      where.push(
        "NOT EXISTS (SELECT 1 FROM collections t WHERE t.id = ANY(p.collection_ids) AND t.deleted_at IS NULL)",
      );
    else if (collection) {
      if (!isUuid(collection)) throw badRequest("Invalid collection");
      add("p.collection_ids @> ARRAY[?::uuid]", collection);
    }
    if (folder) {
      if (!isUuid(folder)) throw badRequest("Invalid folder");
      add(
        "p.collection_ids && ARRAY(SELECT id FROM collections WHERE folder_id = ?::uuid AND deleted_at IS NULL)",
        folder,
      );
    }
    if (source) add("p.source = ?", source);
    else where.push(`p.source <> '${VISITED}'`);
    const limit = Math.min(Math.max(queryInt(req, "limit") ?? 100, 1), 500);
    const offset = Math.max(queryInt(req, "offset") ?? 0, 0);
    const w = where.join(" AND ");
    const [items, total] = await Promise.all([
      ctx.pool.query<PlaceDbRow>(
        `SELECT ${PLACE_COLS} FROM places p WHERE ${w} ORDER BY lower(p.name), p.id
          OFFSET ${offset} LIMIT ${limit}`,
        params,
      ),
      ctx.pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM places p WHERE ${w}`, params),
    ]);
    const body: PlaceListResponse = { items: items.rows.map(toPlace), total: total.rows[0]!.n };
    res.json(body);
  });

  /** Everything about one place, including the source's own record. */
  r.get("/places/:id", requireUser, async (req, res) => {
    const user = userOf(req);
    const id = idParam(req, "id", "Place");
    const { rows } = await ctx.pool.query<
      PlaceDbRow & { details: Record<string, unknown> | null; externalIds: Record<string, string> | null }
    >(
      `SELECT ${PLACE_COLS}, p.details, p.external_ids AS "externalIds"
         FROM places p WHERE p.id = $1 AND p.owner_id = $2 AND p.deleted_at IS NULL`,
      [id, user.id],
    );
    const row = rows[0];
    if (!row) throw notFound("Place");
    const body: PlaceDetail = { ...toPlace(row), details: row.details, externalIds: row.externalIds };
    res.json(body);
  });

  /** A new place goes in the collections it names, or in My places. */
  r.post("/places", requireUser, async (req, res) => {
    const user = userOf(req);
    const b = bodyOf(req);
    const name = str(b, "name", { min: 1, max: 200 });
    const notes = optNullableStr(b, "notes", { max: 10_000 }) ?? null;
    const lat = coord(b, "lat");
    const lon = coord(b, "lon");
    let collectionIds = idList(b, "collectionIds", 100) ?? [];
    await checkCollections(ctx, user.id, collectionIds);
    if (collectionIds.length === 0) collectionIds = [await myPlacesId(ctx.pool, user.id)];
    const id = newId();
    await ctx.pool.query(
      `INSERT INTO places (id, owner_id, updated_at, name, notes, geom, radius_m, source, collection_ids)
       VALUES ($1, $2, now(), $3, $4, ST_SetSRID(ST_MakePoint($5, $6), 4326), 75, 'manual', $7::uuid[])`,
      [id, user.id, name, notes, lon, lat, collectionIds],
    );
    res.status(201).json(await getPlace(user.id, id));
  });

  r.patch("/places/:id", requireUser, async (req, res) => {
    const user = userOf(req);
    const id = idParam(req, "id", "Place");
    await getPlace(user.id, id);
    const b = bodyOf(req);
    const sets: string[] = [];
    const params: unknown[] = [id, user.id];
    const set = (col: string, v: unknown) => {
      params.push(v);
      sets.push(`${col} = $${params.length}`);
    };
    const name = optStr(b, "name", { min: 1, max: 200 });
    if (name !== undefined) set("name", name);
    const notes = optNullableStr(b, "notes", { max: 10_000 });
    if (notes !== undefined) set("notes", notes);
    if (b.lat !== undefined || b.lon !== undefined) {
      const lat = coord(b, "lat");
      const lon = coord(b, "lon");
      params.push(lon, lat);
      sets.push(`geom = ST_SetSRID(ST_MakePoint($${params.length - 1}, $${params.length}), 4326)`);
    }
    const style = parseStyle(b.style, ["color", "icon", "size", "opacity"]);
    if (style !== undefined) set("style", style === null ? null : JSON.stringify(style));
    if (sets.length > 0)
      await ctx.pool.query(`UPDATE places SET ${sets.join(", ")}, ${TOUCH} WHERE id = $1 AND owner_id = $2`, params);
    res.json(await getPlace(user.id, id));
  });

  r.delete("/places/:id", requireUser, async (req, res) => {
    const user = userOf(req);
    const id = idParam(req, "id", "Place");
    const { rowCount } = await ctx.pool.query(
      `UPDATE places SET deleted_at = now(), ${TOUCH} WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL`,
      [id, user.id],
    );
    if (!rowCount) throw notFound("Place");
    res.status(204).end();
  });

  /** Bulk collection membership. Only places that actually change are touched (and re-sent to phones). */
  r.post("/places/collections", requireUser, async (req, res) => {
    const user = userOf(req);
    const b = bodyOf(req);
    const placeIds = idList(b, "placeIds", MAX_BULK);
    if (!placeIds?.length) throw badRequest("placeIds is required");
    // keepInOne: never take anything out of its only collection (the web always asks for this).
    const result = await setTags(
      ctx,
      "places",
      user.id,
      placeIds,
      idList(b, "add", 100) ?? [],
      idList(b, "remove", 100) ?? [],
      b.keepInOne === true,
    );
    res.json(result);
  });

  /** One style for many places, notes and lines/areas at once (null: they follow their collection again). */
  r.post("/styles", requireUser, async (req, res) => {
    const user = userOf(req);
    const b = bodyOf(req);
    if (b.style === undefined) throw badRequest("style is required (null to reset)");
    const style = parseStyle(b.style) ?? null;
    const json = (s: ItemStyle | null) => (s === null ? null : JSON.stringify(s));
    // Points don't have a line width; lines and areas don't have a marker.
    const pointStyle = style && { ...style, width: undefined };
    const lineStyle = style && { ...style, icon: undefined, size: undefined };
    const clean = (s: ItemStyle | null) =>
      s && Object.values(s).some((v) => v !== undefined) ? JSON.parse(JSON.stringify(s)) : null;
    let updated = 0;
    for (const table of ["places", "notes"] as const) {
      const ids = idList(b, table, MAX_BULK) ?? [];
      if (!ids.length) continue;
      const r1 = await ctx.pool.query(
        `UPDATE ${table} SET style = $3::jsonb, ${TOUCH}
          WHERE owner_id = $1 AND id = ANY($2::uuid[]) AND deleted_at IS NULL AND style IS DISTINCT FROM $3::jsonb`,
        [user.id, ids, json(clean(pointStyle))],
      );
      updated += r1.rowCount ?? 0;
    }
    const features = idList(b, "features", MAX_BULK) ?? [];
    if (features.length) {
      const r2 = await ctx.pool.query(
        "UPDATE collection_features SET style = $3::jsonb WHERE owner_id = $1 AND id = ANY($2::uuid[])",
        [user.id, features, json(clean(lineStyle))],
      );
      updated += r2.rowCount ?? 0;
    }
    res.json({ updated });
  });

  return r;
}
