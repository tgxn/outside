// Places & lists management for the web (docs/16-maps-and-library.md#places--lists). A list is a tag,
// a group of lists is a tag group. Phones edit the same rows through /sync, so every write here sets
// updated_at = now() and a new seq: phones pull it, and the last write wins (docs/adr/0012-offline-sync-lww.md).
// The map's GeoJSON (GET /places) stays in the library module.
import {
  type LibraryTag,
  type LibraryTagGroup,
  MARKER_ICONS,
  type MarkerIcon,
  type PlaceDetail,
  type PlaceListResponse,
  type PlaceRow,
} from "@outside/shared";
import { type Request, Router } from "express";
import type { PoolClient } from "pg";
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
  queryInt,
  queryStr,
  str,
  uuidField,
} from "../../lib/body";
import { badRequest, conflict, notFound } from "../../lib/errors";
import { isUuid, newId } from "../../lib/ids";

/** Every write: a new edit time and sync cursor, so phones pull the change. */
const TOUCH = "updated_at = now(), seq = nextval('sync_seq')";
/** Imported visited places: thousands of them, so the list only shows them when asked. */
const VISITED = "google-visit";
const MAX_BULK = 5000;

const PLACE_COLS = `p.id, p.name, p.notes, p.source, p.updated_at AS "updatedAt", p.source_ts AS ts,
  ST_Y(ST_PointOnSurface(p.geom)) AS lat, ST_X(ST_PointOnSurface(p.geom)) AS lon,
  ARRAY(SELECT t.id FROM tags t WHERE t.id = ANY(p.tag_ids) AND t.deleted_at IS NULL) AS "tagIds"`;

type PlaceDbRow = Omit<PlaceRow, "updatedAt" | "ts"> & { updatedAt: Date; ts: Date | null };
const toPlace = (r: PlaceDbRow): PlaceRow => ({ ...r, ts: r.ts?.getTime() ?? null, updatedAt: r.updatedAt.getTime() });

const TAG_SELECT = `SELECT t.id, t.name, t.color, t.icon, t.group_id AS "groupId", g.name AS "groupName",
    (SELECT count(*)::int FROM places p WHERE p.owner_id = t.owner_id AND p.deleted_at IS NULL
        AND p.tag_ids @> ARRAY[t.id]) AS "placeCount"
  FROM tags t LEFT JOIN tag_groups g ON g.id = t.group_id`;

const GROUP_SELECT = `SELECT g.id, g.name, g.color,
    (SELECT count(*)::int FROM places p WHERE p.owner_id = g.owner_id AND p.deleted_at IS NULL
        AND p.tag_ids && ARRAY(SELECT id FROM tags WHERE group_id = g.id AND deleted_at IS NULL)) AS "placeCount"
  FROM tag_groups g`;

// ---------- small body helpers ----------

function coord(b: Body, key: "lat" | "lon"): number {
  const v = b[key];
  const max = key === "lat" ? 90 : 180;
  if (typeof v !== "number" || !Number.isFinite(v) || Math.abs(v) > max) throw badRequest(`${key} must be a number`);
  return v;
}

function idList(b: Body, key: string, max: number): string[] | undefined {
  const v = b[key];
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.length > max || !v.every(isUuid)) throw badRequest(`${key} must be a list of ids`);
  return [...new Set(v as string[])];
}

const optColor = (b: Body) => optNullableStr(b, "color", { pattern: COLOR_RE });

function optIcon(b: Body): MarkerIcon | null | undefined {
  return b.icon === null ? null : optEnum(b, "icon", MARKER_ICONS);
}

/** `%term%` for ILIKE, with the user's own % and _ taken literally. */
const like = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

async function inTx<T>(ctx: AppContext, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await ctx.pool.connect();
  try {
    await c.query("BEGIN");
    const out = await fn(c);
    await c.query("COMMIT");
    return out;
  } catch (err) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
}

export function placesRoutes(ctx: AppContext): Router {
  const r = Router();

  // ---------- lookups ----------

  async function getPlace(ownerId: string, id: string): Promise<PlaceRow> {
    const { rows } = await ctx.pool.query<PlaceDbRow>(
      `SELECT ${PLACE_COLS} FROM places p WHERE p.id = $1 AND p.owner_id = $2 AND p.deleted_at IS NULL`,
      [id, ownerId],
    );
    if (!rows[0]) throw notFound("Place");
    return toPlace(rows[0]);
  }

  async function getTag(ownerId: string, id: string): Promise<LibraryTag> {
    const { rows } = await ctx.pool.query<LibraryTag>(
      `${TAG_SELECT} WHERE t.id = $1 AND t.owner_id = $2 AND t.deleted_at IS NULL`,
      [id, ownerId],
    );
    if (!rows[0]) throw notFound("List");
    return rows[0];
  }

  async function getGroup(ownerId: string, id: string): Promise<LibraryTagGroup> {
    const { rows } = await ctx.pool.query<LibraryTagGroup>(
      `${GROUP_SELECT} WHERE g.id = $1 AND g.owner_id = $2 AND g.deleted_at IS NULL`,
      [id, ownerId],
    );
    if (!rows[0]) throw notFound("List group");
    return rows[0];
  }

  /** Every id must be one of the owner's live lists. */
  async function checkTags(ownerId: string, ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    const { rows } = await ctx.pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM tags WHERE owner_id = $1 AND id = ANY($2::uuid[]) AND deleted_at IS NULL",
      [ownerId, ids],
    );
    if (rows[0]!.n !== ids.length) throw badRequest("Unknown list");
  }

  async function checkGroup(ownerId: string, id: string | null | undefined): Promise<void> {
    if (id) await getGroup(ownerId, id);
  }

  /** Two lists with one name in one group only confuse; names compare without case. */
  async function checkTagName(ownerId: string, name: string, groupId: string | null, except?: string) {
    const { rows } = await ctx.pool.query(
      `SELECT 1 FROM tags WHERE owner_id = $1 AND deleted_at IS NULL AND lower(name) = lower($2)
          AND group_id IS NOT DISTINCT FROM $3 AND id IS DISTINCT FROM $4 LIMIT 1`,
      [ownerId, name, groupId, except ?? null],
    );
    if (rows.length) throw conflict(`There's already a list called “${name}” there`);
  }

  // ---------- places ----------

  /** The Places page: search and filters, paged. Visited places only when `source` asks for them. */
  r.get("/places/list", requireUser, async (req: Request, res) => {
    const user = userOf(req);
    const where = ["p.owner_id = $1", "p.deleted_at IS NULL"];
    const params: unknown[] = [user.id];
    const add = (sql: string, v: unknown) => {
      params.push(v);
      where.push(sql.replaceAll("?", `$${params.length}`));
    };
    const q = queryStr(req, "q")?.trim();
    const tag = queryStr(req, "tag");
    const group = queryStr(req, "tagGroup");
    const source = queryStr(req, "source");
    if (q) add("(p.name ILIKE ? OR p.notes ILIKE ?)", like(q));
    if (tag === "none")
      where.push("NOT EXISTS (SELECT 1 FROM tags t WHERE t.id = ANY(p.tag_ids) AND t.deleted_at IS NULL)");
    else if (tag) {
      if (!isUuid(tag)) throw badRequest("Invalid list");
      add("p.tag_ids @> ARRAY[?::uuid]", tag);
    }
    if (group) {
      if (!isUuid(group)) throw badRequest("Invalid list group");
      add("p.tag_ids && ARRAY(SELECT id FROM tags WHERE group_id = ?::uuid AND deleted_at IS NULL)", group);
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
      PlaceDbRow & {
        details: Record<string, unknown> | null;
        externalIds: Record<string, string> | null;
        createdAt: Date;
      }
    >(
      `SELECT ${PLACE_COLS}, p.details, p.external_ids AS "externalIds", p.created_at AS "createdAt"
         FROM places p WHERE p.id = $1 AND p.owner_id = $2 AND p.deleted_at IS NULL`,
      [id, user.id],
    );
    const row = rows[0];
    if (!row) throw notFound("Place");
    const body: PlaceDetail = {
      ...toPlace(row),
      details: row.details,
      externalIds: row.externalIds,
      createdAt: row.createdAt.getTime(),
    };
    res.json(body);
  });

  r.post("/places", requireUser, async (req, res) => {
    const user = userOf(req);
    const b = bodyOf(req);
    const name = str(b, "name", { min: 1, max: 200 });
    const notes = optNullableStr(b, "notes", { max: 10_000 }) ?? null;
    const lat = coord(b, "lat");
    const lon = coord(b, "lon");
    const tagIds = idList(b, "tagIds", 100) ?? [];
    await checkTags(user.id, tagIds);
    const id = newId();
    await ctx.pool.query(
      `INSERT INTO places (id, owner_id, updated_at, name, notes, geom, radius_m, source, tag_ids)
       VALUES ($1, $2, now(), $3, $4, ST_SetSRID(ST_MakePoint($5, $6), 4326), 75, 'manual', $7::uuid[])`,
      [id, user.id, name, notes, lon, lat, tagIds],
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

  /** Bulk list membership. Only places that actually change are touched (and re-sent to phones). */
  r.post("/places/tags", requireUser, async (req, res) => {
    const user = userOf(req);
    const b = bodyOf(req);
    const placeIds = idList(b, "placeIds", MAX_BULK);
    if (!placeIds?.length) throw badRequest("placeIds is required");
    const addIds = idList(b, "add", 100) ?? [];
    const removeIds = idList(b, "remove", 100) ?? [];
    if (!addIds.length && !removeIds.length) throw badRequest("Nothing to add or remove");
    await checkTags(user.id, addIds);
    const { rowCount } = await ctx.pool.query(
      `UPDATE places
          SET tag_ids = ARRAY(SELECT DISTINCT x FROM unnest(tag_ids || $3::uuid[]) x WHERE x <> ALL($4::uuid[])), ${TOUCH}
        WHERE owner_id = $1 AND id = ANY($2::uuid[]) AND deleted_at IS NULL
          AND (NOT tag_ids @> $3::uuid[] OR tag_ids && $4::uuid[])`,
      [user.id, placeIds, addIds, removeIds],
    );
    res.json({ updated: rowCount ?? 0 });
  });

  // ---------- lists (tags) ----------

  r.post("/tags", requireUser, async (req, res) => {
    const user = userOf(req);
    const b = bodyOf(req);
    const name = str(b, "name", { min: 1, max: 100 });
    const groupId = b.groupId == null ? null : uuidField(b, "groupId");
    await checkGroup(user.id, groupId);
    await checkTagName(user.id, name, groupId);
    const id = newId();
    await ctx.pool.query(
      "INSERT INTO tags (id, owner_id, updated_at, name, color, icon, group_id) VALUES ($1, $2, now(), $3, $4, $5, $6)",
      [id, user.id, name, optColor(b) ?? null, optIcon(b) ?? null, groupId],
    );
    res.status(201).json(await getTag(user.id, id));
  });

  r.patch("/tags/:id", requireUser, async (req, res) => {
    const user = userOf(req);
    const id = idParam(req, "id", "List");
    const tag = await getTag(user.id, id);
    const b = bodyOf(req);
    const sets: string[] = [];
    const params: unknown[] = [id, user.id];
    const set = (col: string, v: unknown) => {
      params.push(v);
      sets.push(`${col} = $${params.length}`);
    };
    const name = optStr(b, "name", { min: 1, max: 100 });
    const groupId = b.groupId === null ? null : b.groupId === undefined ? undefined : uuidField(b, "groupId");
    if (groupId !== undefined) await checkGroup(user.id, groupId);
    if (name !== undefined || groupId !== undefined)
      await checkTagName(user.id, name ?? tag.name, groupId === undefined ? tag.groupId : groupId, id);
    if (name !== undefined) set("name", name);
    if (groupId !== undefined) set("group_id", groupId);
    const color = optColor(b);
    if (color !== undefined) set("color", color);
    const icon = optIcon(b);
    if (icon !== undefined) set("icon", icon);
    if (sets.length > 0)
      await ctx.pool.query(`UPDATE tags SET ${sets.join(", ")}, ${TOUCH} WHERE id = $1 AND owner_id = $2`, params);
    res.json(await getTag(user.id, id));
  });

  /** The list goes; its places stay, without it. Maps stop showing it. */
  r.delete("/tags/:id", requireUser, async (req, res) => {
    const user = userOf(req);
    const id = idParam(req, "id", "List");
    await getTag(user.id, id);
    await inTx(ctx, async (c) => {
      for (const table of ["places", "notes"])
        await c.query(
          `UPDATE ${table} SET tag_ids = array_remove(tag_ids, $2::uuid), ${TOUCH}
            WHERE owner_id = $1 AND tag_ids @> ARRAY[$2::uuid]`,
          [user.id, id],
        );
      await c.query("DELETE FROM map_items WHERE kind = 'tag' AND ref_id = $1", [id]);
      await c.query(`UPDATE tags SET deleted_at = now(), ${TOUCH} WHERE id = $1`, [id]);
    });
    res.status(204).end();
  });

  /** Merge this list into another: its places join `into`, maps showing it show `into`, and it's deleted. */
  r.post("/tags/:id/merge", requireUser, async (req, res) => {
    const user = userOf(req);
    const id = idParam(req, "id", "List");
    const into = uuidField(bodyOf(req), "into");
    if (into === id) throw badRequest("Can't merge a list into itself");
    await getTag(user.id, id);
    await getTag(user.id, into);
    await inTx(ctx, async (c) => {
      for (const table of ["places", "notes"])
        await c.query(
          `UPDATE ${table}
              SET tag_ids = ARRAY(SELECT DISTINCT unnest(array_remove(tag_ids, $2::uuid) || ARRAY[$3::uuid])), ${TOUCH}
            WHERE owner_id = $1 AND tag_ids @> ARRAY[$2::uuid]`,
          [user.id, id, into],
        );
      // A map that already shows both keeps one item.
      await c.query(
        `DELETE FROM map_items i WHERE i.kind = 'tag' AND i.ref_id = $1
            AND EXISTS (SELECT 1 FROM map_items j WHERE j.map_id = i.map_id AND j.kind = 'tag' AND j.ref_id = $2)`,
        [id, into],
      );
      await c.query("UPDATE map_items SET ref_id = $2 WHERE kind = 'tag' AND ref_id = $1", [id, into]);
      await c.query(`UPDATE tags SET deleted_at = now(), ${TOUCH} WHERE id = $1`, [id]);
    });
    res.json(await getTag(user.id, into));
  });

  // ---------- list groups (tag groups) ----------

  r.post("/tag-groups", requireUser, async (req, res) => {
    const user = userOf(req);
    const b = bodyOf(req);
    const id = newId();
    await ctx.pool.query(
      "INSERT INTO tag_groups (id, owner_id, updated_at, name, color) VALUES ($1, $2, now(), $3, $4)",
      [id, user.id, str(b, "name", { min: 1, max: 100 }), optColor(b) ?? null],
    );
    res.status(201).json(await getGroup(user.id, id));
  });

  r.patch("/tag-groups/:id", requireUser, async (req, res) => {
    const user = userOf(req);
    const id = idParam(req, "id", "List group");
    await getGroup(user.id, id);
    const b = bodyOf(req);
    const name = optStr(b, "name", { min: 1, max: 100 });
    const color = optColor(b);
    if (name !== undefined || color !== undefined)
      await ctx.pool.query(
        `UPDATE tag_groups SET name = COALESCE($3, name), color = CASE WHEN $4 THEN $5 ELSE color END, ${TOUCH}
          WHERE id = $1 AND owner_id = $2`,
        [id, user.id, name ?? null, color !== undefined, color ?? null],
      );
    res.json(await getGroup(user.id, id));
  });

  /** The group goes; its lists stay, ungrouped. */
  r.delete("/tag-groups/:id", requireUser, async (req, res) => {
    const user = userOf(req);
    const id = idParam(req, "id", "List group");
    await getGroup(user.id, id);
    await inTx(ctx, async (c) => {
      await c.query(`UPDATE tags SET group_id = NULL, ${TOUCH} WHERE owner_id = $1 AND group_id = $2`, [user.id, id]);
      await c.query("DELETE FROM map_items WHERE kind = 'tag_group' AND ref_id = $1", [id]);
      await c.query(`UPDATE tag_groups SET deleted_at = now(), ${TOUCH} WHERE id = $1`, [id]);
    });
    res.status(204).end();
  });

  return r;
}
