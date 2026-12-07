// Maps: named collections of references to library content (docs/16-maps-and-library.md).
import type { MapDetail, MapItem, MapItemKind, MapSummary } from "@outside/shared";
import type { QueryResultRow } from "pg";
import type { AppContext } from "../../context";
import type { MapItemRow, MapRow, UserRow } from "../../db/schema";
import { badRequest, notFound } from "../../lib/errors";
import { newId } from "../../lib/ids";
import { readableTrackIds, requireTrackAccess } from "../tracks/service";

const ms = (d: Date): number => d.getTime();

/** Display names for places.source, used for "places by source" items. */
export const PLACE_SOURCE_LABELS: Record<string, string> = {
  manual: "My places",
  "google-visit": "Google visited places",
  "google-saved": "Google saved places",
  "google-labeled": "Google labeled places",
  "google-review": "Google reviews",
  kml: "My Maps pins",
  "owntracks-waypoint": "OwnTracks regions",
  "ha-zone": "Home Assistant zones",
};

interface MapRowWithCount extends MapRow {
  itemCount: number;
}

function summary(m: MapRowWithCount): MapSummary {
  return {
    id: m.id,
    name: m.name,
    description: m.description,
    kind: m.kind,
    theme: m.theme,
    itemCount: m.itemCount,
    importId: m.importId,
    createdAt: ms(m.createdAt),
    updatedAt: ms(m.updatedAt),
  };
}

const SELECT_MAPS = `
SELECT m.id, m.owner_id AS "ownerId", m.name, m.description, m.kind, m.theme, m.view, m.import_id AS "importId",
       m.created_at AS "createdAt", m.updated_at AS "updatedAt",
       (SELECT count(*)::int FROM map_items i WHERE i.map_id = m.id) AS "itemCount"
  FROM maps m`;

/** Every user has one personal map: created on first use with their phones and their own places. */
export async function ensurePersonalMap(ctx: AppContext, userId: string): Promise<void> {
  const id = newId();
  const created = await ctx.pool.query(
    `INSERT INTO maps (id, owner_id, name, kind) VALUES ($1, $2, 'Personal', 'personal')
     ON CONFLICT (owner_id) WHERE kind = 'personal' DO NOTHING`,
    [id, userId],
  );
  if (!created.rowCount) return;
  await ctx.pool.query(
    "INSERT INTO map_items (id, map_id, kind, ref_id, sort) VALUES ($1, $2, 'own_content', NULL, 0)",
    [newId(), id],
  );
  const { rows } = await ctx.pool.query<{ track_id: string }>(
    "SELECT track_id FROM devices WHERE user_id = $1 ORDER BY created_at",
    [userId],
  );
  let sort = 1;
  for (const r of rows) {
    await ctx.pool.query("INSERT INTO map_items (id, map_id, kind, ref_id, sort) VALUES ($1, $2, 'track', $3, $4)", [
      newId(),
      id,
      r.track_id,
      sort++,
    ]);
  }
}

/** Put a track or a list on the owner's personal map (once). */
export async function addToPersonalMap(
  ctx: AppContext,
  userId: string,
  kind: "track" | "tag",
  refId: string,
): Promise<void> {
  await ensurePersonalMap(ctx, userId);
  await ctx.pool.query(
    `INSERT INTO map_items (id, map_id, kind, ref_id, sort)
     SELECT $1, m.id, $4, $3, coalesce((SELECT max(sort) + 1 FROM map_items WHERE map_id = m.id), 0)
       FROM maps m WHERE m.owner_id = $2 AND m.kind = 'personal'
        AND NOT EXISTS (SELECT 1 FROM map_items i WHERE i.map_id = m.id AND i.kind = $4 AND i.ref_id = $3)`,
    [newId(), userId, refId, kind],
  );
}

/** New phones show up on their owner's personal map. */
export const addTrackToPersonalMap = (ctx: AppContext, userId: string, trackId: string) =>
  addToPersonalMap(ctx, userId, "track", trackId);

/** Lists that go on the personal map when an import creates them: Google's saved/starred places, favourites. */
export const DEFAULT_LIST_RE = /^(saved places|starred( places)?|favou?rites?( places)?)$/i;

export async function listMaps(ctx: AppContext, userId: string): Promise<MapSummary[]> {
  await ensurePersonalMap(ctx, userId);
  const { rows } = await ctx.pool.query<MapRowWithCount>(
    `${SELECT_MAPS} WHERE m.owner_id = $1 ORDER BY (m.kind = 'personal') DESC, m.name`,
    [userId],
  );
  return rows.map(summary);
}

export async function requireMap(ctx: AppContext, userId: string, id: string): Promise<MapRowWithCount> {
  const { rows } = await ctx.pool.query<MapRowWithCount>(`${SELECT_MAPS} WHERE m.id = $1 AND m.owner_id = $2`, [
    id,
    userId,
  ]);
  if (!rows[0]) throw notFound("Map");
  return rows[0];
}

interface ItemRow {
  id: string;
  kind: MapItemKind;
  refId: string | null;
  params: Record<string, unknown> | null;
  visible: boolean;
  sort: number;
  label: string | null;
  style: MapItemRow["style"];
}

/** Resolve items to names, counts and colours; items whose target is gone (or not readable) are dropped. */
export async function resolveItems(ctx: AppContext, user: UserRow, rows: ItemRow[]): Promise<MapItem[]> {
  const readable = new Set(await readableTrackIds(ctx, user.id));
  const out: MapItem[] = [];
  for (const r of rows) {
    const base = { ...r };
    const q = async <T extends QueryResultRow>(sql: string, params: unknown[]) =>
      (await ctx.pool.query<T>(sql, params)).rows[0];
    switch (r.kind) {
      case "track":
      case "segments": {
        if (!r.refId || !readable.has(r.refId)) continue;
        const t = await q<{ name: string; color: string; n: number; a: Date | null; b: Date | null; segs: number }>(
          `SELECT name, color, point_count::int AS n, first_ts AS a, last_ts AS b,
                  (SELECT count(*)::int FROM segments s WHERE s.track_id = t.id) AS segs
             FROM tracks t WHERE id = $1`,
          [r.refId],
        );
        if (!t) continue;
        out.push({
          ...base,
          name: r.kind === "track" ? t.name : `${t.name}: visits & trips`,
          count: r.kind === "track" ? t.n : t.segs,
          color: r.style?.color ?? t.color,
          from: t.a?.getTime() ?? null,
          to: t.b?.getTime() ?? null,
        });
        break;
      }
      case "layer": {
        const l = await q<{ name: string; n: number }>(
          `SELECT name, (SELECT count(*)::int FROM layer_features f WHERE f.layer_id = l.id) AS n
             FROM layers l WHERE id = $1 AND owner_id = $2`,
          [r.refId, user.id],
        );
        if (l) out.push({ ...base, name: l.name, count: l.n, color: r.style?.color ?? null });
        break;
      }
      case "tag": {
        const t = await q<{ name: string; grp: string | null; color: string | null; n: number }>(
          `SELECT t.name, g.name AS grp, t.color,
                  (SELECT count(*)::int FROM places p WHERE p.owner_id = $2 AND p.deleted_at IS NULL AND p.tag_ids @> ARRAY[t.id]) AS n
             FROM tags t LEFT JOIN tag_groups g ON g.id = t.group_id
            WHERE t.id = $1 AND t.owner_id = $2 AND t.deleted_at IS NULL`,
          [r.refId, user.id],
        );
        if (t)
          out.push({
            ...base,
            name: t.grp ? `${t.grp} ▸ ${t.name}` : t.name,
            count: t.n,
            color: r.style?.color ?? t.color,
          });
        break;
      }
      case "tag_group": {
        const g = await q<{ name: string; color: string | null; n: number }>(
          `SELECT g.name, g.color,
                  (SELECT count(*)::int FROM places p WHERE p.owner_id = $2 AND p.deleted_at IS NULL
                      AND p.tag_ids && ARRAY(SELECT id FROM tags WHERE group_id = g.id AND deleted_at IS NULL)) AS n
             FROM tag_groups g WHERE g.id = $1 AND g.owner_id = $2 AND g.deleted_at IS NULL`,
          [r.refId, user.id],
        );
        if (g) out.push({ ...base, name: g.name, count: g.n, color: r.style?.color ?? g.color });
        break;
      }
      case "place": {
        const p = await q<{ name: string }>(
          "SELECT name FROM places WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL",
          [r.refId, user.id],
        );
        if (p) out.push({ ...base, name: p.name, count: 1, color: r.style?.color ?? null });
        break;
      }
      case "own_content": {
        const source = typeof r.params?.source === "string" ? r.params.source : null;
        if (source) {
          // A set of places by where they came from (e.g. every Google visited place).
          const c = await q<{ n: number }>(
            "SELECT count(*)::int AS n FROM places WHERE owner_id = $1 AND deleted_at IS NULL AND source = $2",
            [user.id, source],
          );
          out.push({
            ...base,
            name: PLACE_SOURCE_LABELS[source] ?? `${source} places`,
            count: c?.n ?? 0,
            color: r.style?.color ?? null,
          });
          break;
        }
        const c = await q<{ n: number }>(
          `SELECT (SELECT count(*) FROM places WHERE owner_id = $1 AND deleted_at IS NULL AND source = 'manual')
                + (SELECT count(*) FROM notes WHERE owner_id = $1 AND deleted_at IS NULL) AS n`,
          [user.id],
        );
        out.push({ ...base, name: "My places & notes", count: Number(c?.n ?? 0), color: r.style?.color ?? null });
        break;
      }
    }
  }
  return out;
}

const SELECT_ITEMS = `SELECT id, kind, ref_id AS "refId", params, visible, sort, label, style FROM map_items`;

export async function mapDetail(ctx: AppContext, user: UserRow, id: string): Promise<MapDetail> {
  const m = await requireMap(ctx, user.id, id);
  const { rows } = await ctx.pool.query<ItemRow>(`${SELECT_ITEMS} WHERE map_id = $1 ORDER BY sort, id`, [id]);
  return { ...summary(m), items: await resolveItems(ctx, user, rows) };
}

export async function itemOf(ctx: AppContext, user: UserRow, mapId: string, itemId: string): Promise<MapItem> {
  const { rows } = await ctx.pool.query<ItemRow>(`${SELECT_ITEMS} WHERE map_id = $1 AND id = $2`, [mapId, itemId]);
  if (!rows[0]) throw notFound("Map item");
  const [item] = await resolveItems(ctx, user, rows);
  if (!item) throw notFound("Map item");
  return item;
}

/** Check that the user may put this reference on a map. */
export async function checkRef(ctx: AppContext, user: UserRow, kind: MapItemKind, refId: string | null): Promise<void> {
  if (kind === "own_content") return;
  if (!refId) throw badRequest(`${kind} items need a refId`);
  if (kind === "track" || kind === "segments") {
    await requireTrackAccess(ctx, user, refId, "read");
    return;
  }
  const table = { layer: "layers", tag: "tags", tag_group: "tag_groups", place: "places" }[kind];
  const soft = kind === "layer" ? "" : " AND deleted_at IS NULL";
  const r = await ctx.pool.query(`SELECT 1 FROM ${table} WHERE id = $1 AND owner_id = $2${soft}`, [refId, user.id]);
  if (!r.rowCount) throw notFound(kind === "tag_group" ? "Tag group" : kind[0]!.toUpperCase() + kind.slice(1));
}
