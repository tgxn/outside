// A collection's lines and areas (docs/adr/0018-tracks-and-collections.md). They belong to exactly one
// collection and aren't synced to phones (yet), so writes here need no seq.
import type { FeatureListResponse, FeatureRow, ItemStyle } from "@outside/shared";
import { Router } from "express";
import type { AppContext } from "../../context";
import { requireUser, userOf } from "../../http/auth";
import { bodyOf, idParam, queryInt, queryStr, uuidField } from "../../lib/body";
import { badRequest, notFound } from "../../lib/errors";
import { isUuid } from "../../lib/ids";
import { parseStyle } from "./common";

const FEATURE_COLS = `f.id, f.collection_id AS "collectionId", ST_GeometryType(f.geom) AS gtype, ST_Dimension(f.geom) AS dim,
  f.properties, f.style, f.import_id AS "importId", f.created_at AS "createdAt",
  CASE WHEN ST_Dimension(f.geom) = 1 THEN ST_Length(f.geom::geography)
       WHEN ST_Dimension(f.geom) = 2 THEN ST_Perimeter(f.geom::geography) END AS "lengthM",
  CASE WHEN ST_Dimension(f.geom) = 2 THEN ST_Area(f.geom::geography) END AS "areaM2",
  ST_XMin(f.geom) AS w, ST_YMin(f.geom) AS s, ST_XMax(f.geom) AS e, ST_YMax(f.geom) AS n`;

interface FeatureDbRow {
  id: string;
  collectionId: string;
  gtype: string;
  dim: number;
  properties: Record<string, unknown> | null;
  style: ItemStyle | null;
  importId: string | null;
  createdAt: Date;
  lengthM: number | null;
  areaM2: number | null;
  w: number;
  s: number;
  e: number;
  n: number;
}

function toFeature(r: FeatureDbRow): FeatureRow {
  const props = r.properties ?? {};
  const name = typeof props.name === "string" && props.name ? props.name : null;
  return {
    id: r.id,
    collectionId: r.collectionId,
    kind: r.dim === 2 ? "area" : r.dim === 1 ? "line" : "point",
    geometryType: r.gtype.replace(/^ST_/, ""),
    name,
    properties: props,
    style: r.style,
    lengthM: r.lengthM,
    areaM2: r.areaM2,
    bbox: [r.w, r.s, r.e, r.n],
    importId: r.importId,
    createdAt: r.createdAt.getTime(),
  };
}

export function featureRoutes(ctx: AppContext): Router {
  const r = Router();

  async function getFeature(ownerId: string, id: string): Promise<FeatureRow> {
    const { rows } = await ctx.pool.query<FeatureDbRow>(
      `SELECT ${FEATURE_COLS} FROM collection_features f WHERE f.id = $1 AND f.owner_id = $2`,
      [id, ownerId],
    );
    if (!rows[0]) throw notFound("Line or area");
    return toFeature(rows[0]);
  }

  async function checkCollection(ownerId: string, id: string): Promise<void> {
    const { rowCount } = await ctx.pool.query(
      "SELECT 1 FROM collections WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL",
      [id, ownerId],
    );
    if (!rowCount) throw notFound("Collection");
  }

  /** A collection's lines and areas, in the order they were made. */
  r.get("/features/list", requireUser, async (req, res) => {
    const user = userOf(req);
    const collection = queryStr(req, "collection");
    if (!collection || !isUuid(collection)) throw badRequest("collection is required");
    await checkCollection(user.id, collection);
    const limit = Math.min(Math.max(queryInt(req, "limit") ?? 100, 1), 500);
    const offset = Math.max(queryInt(req, "offset") ?? 0, 0);
    const [items, total] = await Promise.all([
      ctx.pool.query<FeatureDbRow>(
        `SELECT ${FEATURE_COLS} FROM collection_features f WHERE f.collection_id = $1 AND f.owner_id = $2
          ORDER BY f.created_at, f.id OFFSET ${offset} LIMIT ${limit}`,
        [collection, user.id],
      ),
      ctx.pool.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM collection_features WHERE collection_id = $1 AND owner_id = $2",
        [collection, user.id],
      ),
    ]);
    const body: FeatureListResponse = { items: items.rows.map(toFeature), total: total.rows[0]!.n };
    res.json(body);
  });

  /** Move a line or area to another collection, or style it. */
  r.patch("/features/:id", requireUser, async (req, res) => {
    const user = userOf(req);
    const id = idParam(req, "id", "Line or area");
    await getFeature(user.id, id);
    const b = bodyOf(req);
    if (b.collectionId !== undefined) {
      const collectionId = uuidField(b, "collectionId");
      await checkCollection(user.id, collectionId);
      await ctx.pool.query("UPDATE collection_features SET collection_id = $2 WHERE id = $1", [id, collectionId]);
    }
    const style = parseStyle(b.style, ["color", "opacity", "width"]);
    if (style !== undefined)
      await ctx.pool.query("UPDATE collection_features SET style = $2::jsonb WHERE id = $1", [
        id,
        style === null ? null : JSON.stringify(style),
      ]);
    res.json(await getFeature(user.id, id));
  });

  r.delete("/features/:id", requireUser, async (req, res) => {
    const user = userOf(req);
    const { rowCount } = await ctx.pool.query("DELETE FROM collection_features WHERE id = $1 AND owner_id = $2", [
      idParam(req, "id", "Line or area"),
      user.id,
    ]);
    if (!rowCount) throw notFound("Line or area");
    res.status(204).end();
  });

  return r;
}
