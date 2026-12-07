// Maps API (docs/16-maps-and-library.md#api). Web session or device token; owner only until sharing.
import {
  MARKER_ICONS,
  type AddMapItemRequest,
  type ListResponse,
  type MapItemKind,
  type MapSummary,
} from "@outside/shared";
import { Router } from "express";
import type { AppContext } from "../../context";
import { MAP_ITEM_KINDS } from "../../db/schema";
import { requireUser, userOf } from "../../http/auth";
import { bodyOf, idParam, optBool, optEnum, optNullableStr, optStr, str } from "../../lib/body";
import { badRequest, conflict } from "../../lib/errors";
import { newId } from "../../lib/ids";
import { checkRef, itemOf, listMaps, mapDetail, requireMap } from "./service";

const COLOR = /^#[0-9a-fA-F]{6}$/;

export function mapRoutes(ctx: AppContext): Router {
  const r = Router();

  r.get("/maps", requireUser, async (req, res) => {
    const body: ListResponse<MapSummary> = { items: await listMaps(ctx, userOf(req).id) };
    res.json(body);
  });

  r.post("/maps", requireUser, async (req, res) => {
    const b = bodyOf(req);
    const id = newId();
    await ctx.pool.query("INSERT INTO maps (id, owner_id, name, description) VALUES ($1, $2, $3, $4)", [
      id,
      userOf(req).id,
      str(b, "name", { min: 1, max: 200 }),
      optNullableStr(b, "description", { max: 5000 }) ?? null,
    ]);
    res.status(201).json(await mapDetail(ctx, userOf(req), id));
  });

  r.get("/maps/:id", requireUser, async (req, res) => {
    res.json(await mapDetail(ctx, userOf(req), idParam(req, "id", "Map")));
  });

  r.patch("/maps/:id", requireUser, async (req, res) => {
    const user = userOf(req);
    const id = idParam(req, "id", "Map");
    await requireMap(ctx, user.id, id);
    const b = bodyOf(req);
    const name = optStr(b, "name", { min: 1, max: 200 });
    const description = optNullableStr(b, "description", { max: 5000 });
    const theme = optNullableStr(b, "theme", { max: 40 });
    await ctx.pool.query(
      `UPDATE maps SET name = coalesce($2, name),
                       description = CASE WHEN $3 THEN $4 ELSE description END,
                       theme = CASE WHEN $5 THEN $6 ELSE theme END,
                       updated_at = now()
        WHERE id = $1`,
      [id, name ?? null, description !== undefined, description ?? null, theme !== undefined, theme ?? null],
    );
    res.json(await mapDetail(ctx, user, id));
  });

  r.delete("/maps/:id", requireUser, async (req, res) => {
    const m = await requireMap(ctx, userOf(req).id, idParam(req, "id", "Map"));
    if (m.kind === "personal") throw conflict("The personal map can't be deleted");
    await ctx.pool.query("DELETE FROM maps WHERE id = $1", [m.id]);
    res.status(204).end();
  });

  r.post("/maps/:id/items", requireUser, async (req, res) => {
    const user = userOf(req);
    const mapId = idParam(req, "id", "Map");
    await requireMap(ctx, user.id, mapId);
    const b = bodyOf(req) as Partial<AddMapItemRequest> & Record<string, unknown>;
    const kind = optEnum(b, "kind", MAP_ITEM_KINDS) as MapItemKind | undefined;
    if (!kind) throw badRequest("kind is required");
    const refId = typeof b.refId === "string" ? b.refId : null;
    await checkRef(ctx, user, kind, refId);
    const params = b.params && typeof b.params === "object" ? b.params : null;
    const dup = await ctx.pool.query(
      `SELECT id FROM map_items WHERE map_id = $1 AND kind = $2 AND ref_id IS NOT DISTINCT FROM $3
          AND coalesce(params->>'source', '') = $4`,
      [mapId, kind, refId, typeof params?.source === "string" ? params.source : ""],
    );
    if (dup.rows[0]) throw conflict("Already on this map", { itemId: (dup.rows[0] as { id: string }).id });
    const id = newId();
    await ctx.pool.query(
      `INSERT INTO map_items (id, map_id, kind, ref_id, params, label, sort)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, coalesce((SELECT max(sort) + 1 FROM map_items WHERE map_id = $2), 0))`,
      [
        id,
        mapId,
        kind,
        refId,
        params ? JSON.stringify(params) : null,
        optNullableStr(b, "label", { max: 200 }) ?? null,
      ],
    );
    await ctx.pool.query("UPDATE maps SET updated_at = now() WHERE id = $1", [mapId]);
    res.status(201).json(await itemOf(ctx, user, mapId, id));
  });

  r.patch("/maps/:id/items/:itemId", requireUser, async (req, res) => {
    const user = userOf(req);
    const mapId = idParam(req, "id", "Map");
    const itemId = idParam(req, "itemId", "Map item");
    await requireMap(ctx, user.id, mapId);
    const b = bodyOf(req);
    const visible = optBool(b, "visible");
    const sort = typeof b.sort === "number" && Number.isInteger(b.sort) ? b.sort : undefined;
    const label = optNullableStr(b, "label", { max: 200 });
    let style: string | null | undefined;
    if (b.style === null) style = null;
    else if (b.style && typeof b.style === "object") {
      const s = b.style as Record<string, unknown>;
      const num = (k: string, min: number, max: number) => {
        const v = s[k];
        if (v === undefined || v === null) return undefined;
        if (typeof v !== "number" || v < min || v > max) throw badRequest(`style.${k} must be ${min}–${max}`);
        return v;
      };
      if (s.icon !== undefined && s.icon !== null && !MARKER_ICONS.includes(s.icon as never))
        throw badRequest(`style.icon must be one of ${MARKER_ICONS.join(", ")}`);
      if (s.color !== undefined && (typeof s.color !== "string" || !COLOR.test(s.color)))
        throw badRequest("style.color must be #rrggbb");
      if (s.opacity !== undefined && (typeof s.opacity !== "number" || s.opacity < 0 || s.opacity > 1))
        throw badRequest("style.opacity must be 0–1");
      style = JSON.stringify({
        color: s.color ?? undefined,
        icon: s.icon ?? undefined,
        opacity: num("opacity", 0, 1),
        size: num("size", 0.3, 3),
        width: num("width", 0.5, 12),
      });
    }
    const updated = await ctx.pool.query(
      `UPDATE map_items SET visible = coalesce($3, visible), sort = coalesce($4, sort),
                            label = CASE WHEN $5 THEN $6 ELSE label END,
                            style = CASE WHEN $7 THEN $8::jsonb ELSE style END
        WHERE id = $2 AND map_id = $1`,
      [
        mapId,
        itemId,
        visible ?? null,
        sort ?? null,
        label !== undefined,
        label ?? null,
        style !== undefined,
        style ?? null,
      ],
    );
    if (!updated.rowCount) throw badRequest("No such item on this map");
    res.json(await itemOf(ctx, user, mapId, itemId));
  });

  r.delete("/maps/:id/items/:itemId", requireUser, async (req, res) => {
    const mapId = idParam(req, "id", "Map");
    await requireMap(ctx, userOf(req).id, mapId);
    await ctx.pool.query("DELETE FROM map_items WHERE id = $1 AND map_id = $2", [
      idParam(req, "itemId", "Map item"),
      mapId,
    ]);
    res.status(204).end();
  });

  return r;
}
