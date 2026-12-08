// Shared by the collections, places, notes and features routes (docs/adr/0018-tracks-and-collections.md).
import { type ItemStyle, MARKER_ICONS } from "@outside/shared";
import type { Pool, PoolClient } from "pg";
import type { AppContext } from "../../context";
import { type Body, COLOR_RE } from "../../lib/body";
import { badRequest } from "../../lib/errors";
import { isUuid, newId } from "../../lib/ids";

/** Every write to a synced row: a new edit time and sync cursor, so phones pull the change. */
export const TOUCH = "updated_at = now(), seq = nextval('sync_seq')";
export const MAX_BULK = 5000;
/** The most features one collection's GeoJSON returns. */
export const MAX_FEATURES = 20_000;
export const TS = (p: string) => `timestamptz 'epoch' + ${p}::bigint * interval '1 millisecond'`;

type Queryable = Pool | PoolClient;

/**
 * The owner's "My places" collection, made if it's missing. New places and notes that name no custom
 * map go there (from the web and from phones).
 */
export async function myPlacesId(q: Queryable, ownerId: string): Promise<string> {
  const find = () =>
    q.query<{ id: string }>(
      "SELECT id FROM collections WHERE owner_id = $1 AND system = 'my-places' AND deleted_at IS NULL LIMIT 1",
      [ownerId],
    );
  const found = await find();
  if (found.rows[0]) return found.rows[0].id;
  await q.query(
    `INSERT INTO collections (id, owner_id, updated_at, name, system) VALUES ($1, $2, now(), 'My places', 'my-places')
     ON CONFLICT DO NOTHING`,
    [newId(), ownerId],
  );
  return (await find()).rows[0]!.id;
}

/**
 * A style from a request body: undefined = not given, null = clear it (follow the collection).
 * Only the keys in `keys` are kept.
 */
export function parseStyle(
  v: unknown,
  keys: readonly (keyof ItemStyle)[] = ["color", "icon", "opacity", "size", "width"],
): ItemStyle | null | undefined {
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (typeof v !== "object" || Array.isArray(v)) throw badRequest("style must be an object");
  const s = v as Record<string, unknown>;
  const num = (k: string, min: number, max: number) => {
    const x = s[k];
    if (x === undefined || x === null) return undefined;
    if (typeof x !== "number" || !Number.isFinite(x) || x < min || x > max)
      throw badRequest(`style.${k} must be ${min}–${max}`);
    return x;
  };
  if (s.icon !== undefined && s.icon !== null && !MARKER_ICONS.includes(s.icon as never))
    throw badRequest(`style.icon must be one of ${MARKER_ICONS.join(", ")}`);
  if (s.color !== undefined && s.color !== null && (typeof s.color !== "string" || !COLOR_RE.test(s.color)))
    throw badRequest("style.color must be #rrggbb");
  const all: ItemStyle = {
    color: (s.color as string | null | undefined) ?? undefined,
    icon: (s.icon as ItemStyle["icon"] | null | undefined) ?? undefined,
    opacity: num("opacity", 0, 1),
    size: num("size", 0.3, 3),
    width: num("width", 0.5, 12),
  };
  const out: ItemStyle = {};
  for (const k of keys) if (all[k] !== undefined) (out as Record<string, unknown>)[k] = all[k];
  return Object.keys(out).length > 0 ? out : null;
}

export function coord(b: Body, key: "lat" | "lon"): number {
  const v = b[key];
  const max = key === "lat" ? 90 : 180;
  if (typeof v !== "number" || !Number.isFinite(v) || Math.abs(v) > max) throw badRequest(`${key} must be a number`);
  return v;
}

export function idList(b: Body, key: string, max: number): string[] | undefined {
  const v = b[key];
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.length > max || !v.every(isUuid)) throw badRequest(`${key} must be a list of ids`);
  return [...new Set(v as string[])];
}

/** `%term%` for ILIKE, with the user's own % and _ taken literally. */
export const like = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export async function inTx<T>(ctx: AppContext, fn: (c: PoolClient) => Promise<T>): Promise<T> {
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

/** Every id must be one of the owner's live collections. */
export async function checkCollections(ctx: AppContext, ownerId: string, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const { rows } = await ctx.pool.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM collections WHERE owner_id = $1 AND id = ANY($2::uuid[]) AND deleted_at IS NULL",
    [ownerId, ids],
  );
  if (rows[0]!.n !== ids.length) throw badRequest("Unknown collection");
}

/** A row's live collection ids (soft-deleted collections drop out). */
export const LIVE_COLLECTION_IDS = (col: string) =>
  `ARRAY(SELECT t.id FROM collections t WHERE t.id = ANY(${col}) AND t.deleted_at IS NULL)`;

/**
 * Bulk collection membership for places or notes; only rows that change are touched. With `keepInOne`,
 * nothing is taken out of its last live collection (it would vanish from every map): those rows are
 * left as they are and counted in `kept`.
 */
export async function setTags(
  ctx: AppContext,
  table: "places" | "notes",
  ownerId: string,
  ids: string[],
  add: string[],
  remove: string[],
  keepInOne = false,
): Promise<{ updated: number; kept: number }> {
  if (!add.length && !remove.length) throw badRequest("Nothing to add or remove");
  await checkCollections(ctx, ownerId, add);
  const next = "ARRAY(SELECT DISTINCT x FROM unnest(collection_ids || $3::uuid[]) x WHERE x <> ALL($4::uuid[]))";
  const stillIn = `EXISTS (SELECT 1 FROM collections t WHERE t.id = ANY(${next}) AND t.deleted_at IS NULL)`;
  const { rowCount } = await ctx.pool.query(
    `UPDATE ${table} SET collection_ids = ${next}, ${TOUCH}
      WHERE owner_id = $1 AND id = ANY($2::uuid[]) AND deleted_at IS NULL
        AND (NOT collection_ids @> $3::uuid[] OR collection_ids && $4::uuid[])
        AND (NOT $5::boolean OR ${stillIn})`,
    [ownerId, ids, add, remove, keepInOne],
  );
  let kept = 0;
  if (keepInOne && remove.length) {
    const { rows } = await ctx.pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM ${table}
        WHERE owner_id = $1 AND id = ANY($2::uuid[]) AND deleted_at IS NULL AND collection_ids && $4::uuid[]
          AND NOT ${stillIn}`,
      [ownerId, ids, add, remove],
    );
    kept = rows[0]!.n;
  }
  return { updated: rowCount ?? 0, kept };
}

/** The map's paint reads these properties; anything absent follows the collection. */
export function styleProps(style: ItemStyle | null): Record<string, unknown> {
  if (!style) return {};
  const out: Record<string, unknown> = {};
  if (style.color) out.styleColor = style.color;
  if (style.icon) out.styleIcon = style.icon;
  if (style.size !== undefined) out.styleSize = style.size;
  if (style.opacity !== undefined) out.styleOpacity = style.opacity;
  if (style.width !== undefined) out.styleWidth = style.width;
  return out;
}
