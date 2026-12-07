// Library and content for maps: what you can put on a map, and the GeoJSON to draw it
// (docs/16-maps-and-library.md#library). Owner-only content until sharing exists.
import type {
  DayCount,
  GeoFeatureCollection,
  LibraryResponse,
  LinesResponse,
  ListResponse,
  Lod,
  MarkerIcon,
  SegmentOut,
} from "@outside/shared";
import { Router } from "express";
import type { AppContext } from "../../context";
import { requireUser, userOf } from "../../http/auth";
import { idParam, queryInt, queryStr } from "../../lib/body";
import { badRequest, notFound } from "../../lib/errors";
import { parseEwkb } from "../../lib/ewkb";
import { isUuid } from "../../lib/ids";
import { listMaps } from "../maps/service";
import { listTracksForUser, readableTrackIds, requireTrackAccess } from "../tracks/service";

const TS = (p: string) => `timestamptz 'epoch' + ${p}::bigint * interval '1 millisecond'`;
const MAX_FEATURES = 20_000;
const DAY_MS = 86_400_000;

export function libraryRoutes(ctx: AppContext): Router {
  const r = Router();

  r.get("/library", requireUser, async (req, res) => {
    const user = userOf(req);
    const [maps, tracks, layers, groups, tags, sources] = await Promise.all([
      listMaps(ctx, user.id),
      listTracksForUser(ctx, user.id),
      ctx.pool.query<{
        id: string;
        name: string;
        n: number;
        importId: string | null;
        createdAt: Date;
        mapIds: string[];
      }>(
        `SELECT l.id, l.name, l.import_id AS "importId", l.created_at AS "createdAt",
                (SELECT count(*)::int FROM layer_features f WHERE f.layer_id = l.id) AS n,
                ARRAY(SELECT DISTINCT i.map_id FROM map_items i WHERE i.kind = 'layer' AND i.ref_id = l.id) AS "mapIds"
           FROM layers l WHERE l.owner_id = $1 ORDER BY l.name`,
        [user.id],
      ),
      ctx.pool.query<{ id: string; name: string; color: string | null; n: number }>(
        `SELECT g.id, g.name, g.color,
                (SELECT count(*)::int FROM places p WHERE p.owner_id = $1 AND p.deleted_at IS NULL
                    AND p.tag_ids && ARRAY(SELECT id FROM tags WHERE group_id = g.id AND deleted_at IS NULL)) AS n
           FROM tag_groups g WHERE g.owner_id = $1 AND g.deleted_at IS NULL ORDER BY g.name`,
        [user.id],
      ),
      ctx.pool.query<{
        id: string;
        name: string;
        color: string | null;
        icon: MarkerIcon | null;
        groupId: string | null;
        groupName: string | null;
        n: number;
      }>(
        `SELECT t.id, t.name, t.color, t.icon, t.group_id AS "groupId", g.name AS "groupName",
                (SELECT count(*)::int FROM places p WHERE p.owner_id = $1 AND p.deleted_at IS NULL AND p.tag_ids @> ARRAY[t.id]) AS n
           FROM tags t LEFT JOIN tag_groups g ON g.id = t.group_id
          WHERE t.owner_id = $1 AND t.deleted_at IS NULL ORDER BY g.name NULLS FIRST, t.name`,
        [user.id],
      ),
      ctx.pool.query<{ source: string; n: number }>(
        "SELECT source, count(*)::int AS n FROM places WHERE owner_id = $1 AND deleted_at IS NULL GROUP BY 1 ORDER BY 2 DESC",
        [user.id],
      ),
    ]);
    const body: LibraryResponse = {
      maps,
      tracks,
      layers: layers.rows.map((l) => ({
        id: l.id,
        name: l.name,
        featureCount: l.n,
        importId: l.importId,
        createdAt: l.createdAt.getTime(),
        mapIds: l.mapIds,
      })),
      tagGroups: groups.rows.map((g) => ({ id: g.id, name: g.name, color: g.color, placeCount: g.n })),
      tags: tags.rows.map((t) => ({
        id: t.id,
        name: t.name,
        color: t.color,
        icon: t.icon,
        groupId: t.groupId,
        groupName: t.groupName,
        placeCount: t.n,
      })),
      placeSources: sources.rows.map((s) => ({ source: s.source, count: s.n })),
    };
    res.json(body);
  });

  r.get("/layers/:id/features", requireUser, async (req, res) => {
    const id = idParam(req, "id", "Layer");
    const owned = await ctx.pool.query("SELECT 1 FROM layers WHERE id = $1 AND owner_id = $2", [id, userOf(req).id]);
    if (!owned.rowCount) throw notFound("Layer");
    const { rows } = await ctx.pool.query<{ id: string; geom: string; properties: Record<string, unknown> | null }>(
      "SELECT id, ST_AsGeoJSON(geom, 6) AS geom, properties FROM layer_features WHERE layer_id = $1 LIMIT $2",
      [id, MAX_FEATURES],
    );
    const body: GeoFeatureCollection = {
      type: "FeatureCollection",
      features: rows.map((f) => ({
        type: "Feature",
        id: f.id,
        geometry: JSON.parse(f.geom) as GeoFeatureCollection["features"][number]["geometry"],
        properties: f.properties ?? {},
      })),
    };
    res.json(body);
  });

  /** Places (and, with own=1, your notes) as GeoJSON, filtered by tag, tag group, source or id. */
  r.get("/places", requireUser, async (req, res) => {
    const user = userOf(req);
    const tag = queryStr(req, "tag");
    const group = queryStr(req, "tagGroup");
    const place = queryStr(req, "place");
    const source = queryStr(req, "source");
    const own = queryStr(req, "own") === "1";
    for (const v of [tag, group, place]) if (v !== undefined && !isUuid(v)) throw badRequest("Invalid id");
    const where: string[] = ["p.owner_id = $1", "p.deleted_at IS NULL"];
    const params: unknown[] = [user.id];
    const add = (sql: string, v: unknown) => {
      params.push(v);
      where.push(sql.replace("?", `$${params.length}`));
    };
    if (tag) add("p.tag_ids @> ARRAY[?::uuid]", tag);
    if (group) add("p.tag_ids && ARRAY(SELECT id FROM tags WHERE group_id = ?::uuid AND deleted_at IS NULL)", group);
    if (place) add("p.id = ?::uuid", place);
    if (source) add("p.source = ?", source);
    if (own) where.push("p.source = 'manual'");
    if (!tag && !group && !place && !source && !own) throw badRequest("Filter by tag, tagGroup, place, source or own");
    params.push(MAX_FEATURES);
    const { rows } = await ctx.pool.query<{
      id: string;
      geom: string;
      name: string;
      notes: string | null;
      source: string;
      tagIds: string[];
      icon: string | null;
      ts: Date | null;
    }>(
      // The marker comes from the place's lists: the first (by name) that has an icon. Without one,
      // starred places (Google's "Saved places", or a list called "Starred…") still get a star.
      `SELECT p.id, ST_AsGeoJSON(p.geom, 6) AS geom, p.name, p.notes, p.source, p.source_ts AS ts,
              ARRAY(SELECT t.id FROM tags t WHERE t.id = ANY(p.tag_ids) AND t.deleted_at IS NULL) AS "tagIds",
              COALESCE(
                (SELECT t.icon FROM tags t WHERE t.id = ANY(p.tag_ids) AND t.deleted_at IS NULL AND t.icon IS NOT NULL
                  ORDER BY t.name LIMIT 1),
                (SELECT 'star' FROM tags t WHERE t.id = ANY(p.tag_ids) AND t.deleted_at IS NULL
                    AND t.name ~* '^(saved places|starred)' LIMIT 1)
              ) AS icon
         FROM places p WHERE ${where.join(" AND ")} LIMIT $${params.length}`,
      params,
    );
    const features: GeoFeatureCollection["features"] = rows.map((p) => ({
      type: "Feature",
      id: p.id,
      geometry: JSON.parse(p.geom) as GeoFeatureCollection["features"][number]["geometry"],
      properties: {
        kind: "place",
        // The popup's list actions need the place and its lists.
        id: p.id,
        tagIds: p.tagIds,
        name: p.name,
        description: p.notes ?? undefined,
        source: p.source,
        ...(p.ts ? { savedTs: p.ts.getTime() } : {}),
        ...(p.icon && p.icon !== "dot" ? { icon: p.icon } : {}),
      },
    }));
    if (own) {
      const notes = await ctx.pool.query<{ id: string; geom: string; title: string | null; body: string | null }>(
        "SELECT id, ST_AsGeoJSON(geom, 6) AS geom, title, body FROM notes WHERE owner_id = $1 AND deleted_at IS NULL LIMIT $2",
        [user.id, MAX_FEATURES],
      );
      for (const n of notes.rows) {
        features.push({
          type: "Feature",
          id: n.id,
          geometry: JSON.parse(n.geom) as GeoFeatureCollection["features"][number]["geometry"],
          properties: { kind: "note", name: n.title ?? "Note", description: n.body ?? undefined },
        });
      }
    }
    const body: GeoFeatureCollection = { type: "FeatureCollection", features };
    res.json(body);
  });

  /**
   * A track's stays and moves for a range (step 5's endpoint, brought forward for one day at a time).
   * Imported (Google) and manual ones by default; `source=pipeline` for the active processed
   * version's, `source=all` for both.
   */
  r.get("/segments", requireUser, async (req, res) => {
    const track = queryStr(req, "track");
    if (!isUuid(track)) throw notFound("Track");
    const from = queryInt(req, "from", true);
    const to = queryInt(req, "to", true);
    if (to <= from || to - from > 31 * DAY_MS) throw badRequest("Range must be positive and at most 31 days");
    const source = queryStr(req, "source") ?? "imported";
    if (!["imported", "pipeline", "all"].includes(source)) throw badRequest("source must be imported, pipeline or all");
    const { track: row } = await requireTrackAccess(ctx, userOf(req), track, "read");
    const which =
      source === "imported"
        ? "s.version_id IS NULL"
        : source === "pipeline"
          ? "s.version_id = $4"
          : "(s.version_id IS NULL OR s.version_id = $4)";
    const params: unknown[] = [track, from, to];
    if (source !== "imported") params.push(row.activeVersionId);
    const { rows } = await ctx.pool.query<SegmentOut & { geom: string | null }>(
      `SELECT s.id, s.track_id AS "trackId", s.kind, (extract(epoch FROM s.start_ts) * 1000)::float8 AS "startTs",
              (extract(epoch FROM s.end_ts) * 1000)::float8 AS "endTs", ST_AsGeoJSON(s.geom, 6) AS geom,
              s.mode, s.distance_m AS "distanceM", p.name AS "placeName", s.source
         FROM segments s LEFT JOIN places p ON p.id = s.place_id
        WHERE s.track_id = $1 AND ${which} AND s.end_ts >= ${TS("$2")} AND s.start_ts < ${TS("$3")}
        ORDER BY s.start_ts`,
      params,
    );
    const body: ListResponse<SegmentOut> = {
      items: rows.map((s) => ({
        ...s,
        startTs: Math.round(s.startTs),
        endTs: Math.round(s.endTs),
        geom: s.geom ? (JSON.parse(s.geom) as SegmentOut["geom"]) : null,
      })),
    };
    res.json(body);
  });

  /**
   * Days with points for some tracks, in the viewer's timezone. Raw points for now; step 5 serves
   * the same shape from track_days. `order=desc&limit=1&to=…` finds the previous day with data.
   */
  r.get("/days", requireUser, async (req, res) => {
    const user = userOf(req);
    const want = (queryStr(req, "tracks") ?? "").split(",").filter(isUuid);
    const readable = new Set(await readableTrackIds(ctx, user.id));
    const ids = want.filter((id) => readable.has(id));
    const from = queryInt(req, "from") ?? 0;
    const to = queryInt(req, "to") ?? Date.now() + DAY_MS;
    const limit = Math.min(Math.max(queryInt(req, "limit") ?? 400, 1), 20_000);
    const desc = queryStr(req, "order") === "desc";
    if (ids.length === 0) {
      res.json({ items: [] });
      return;
    }
    if (limit === 1) {
      // Nearest day with data: one index probe per track instead of grouping every point.
      const near = await ctx.pool.query<{ day: string | null }>(
        `SELECT to_char(${desc ? "max" : "min"}(x) AT TIME ZONE $4, 'YYYY-MM-DD') AS day
           FROM (SELECT (SELECT ${desc ? "max" : "min"}(ts) FROM points
                          WHERE track_id = t AND ts >= ${TS("$2")} AND ts < ${TS("$3")}) AS x
                   FROM unnest($1::uuid[]) AS t) s`,
        [ids, from, to, user.timezone],
      );
      const day = near.rows[0]?.day;
      res.json({ items: day ? [{ day, count: 1 }] : [] });
      return;
    }
    const byTrack = queryStr(req, "byTrack") === "1";
    // Day summaries where they exist (fast); raw points for tracks not summarised yet.
    const summarised = await ctx.pool.query<{ id: string }>(
      "SELECT id FROM tracks WHERE id = ANY($1::uuid[]) AND active_version_id IS NOT NULL",
      [ids],
    );
    const withDays = summarised.rows.map((r) => r.id);
    const rawIds = ids.filter((id) => !withDays.includes(id));
    const rows: { day: string; track: string; n: number; dist: number | null }[] = [];
    if (withDays.length > 0) {
      const s = await ctx.pool.query<{ day: string; track: string; n: number; dist: number }>(
        `SELECT to_char(d.day, 'YYYY-MM-DD') AS day, d.track_id AS track, d.point_count AS n, d.distance_m AS dist
           FROM track_days d JOIN tracks t ON t.id = d.track_id AND t.active_version_id = d.version_id
          WHERE d.track_id = ANY($1::uuid[]) AND d.start_ts < ${TS("$3")} AND d.end_ts >= ${TS("$2")}`,
        [withDays, from, to],
      );
      rows.push(...s.rows);
    }
    if (rawIds.length > 0) {
      const raw = await ctx.pool.query<{ day: string; track: string; n: number }>(
        `SELECT to_char(ts AT TIME ZONE $4, 'YYYY-MM-DD') AS day, track_id AS track, count(*)::int AS n
           FROM points WHERE track_id = ANY($1::uuid[]) AND ts >= ${TS("$2")} AND ts < ${TS("$3")}
          GROUP BY 1, 2`,
        [rawIds, from, to, user.timezone],
      );
      rows.push(...raw.rows.map((r) => ({ ...r, dist: null })));
    }
    const byDay = new Map<string, DayCount>();
    for (const r of rows) {
      let d = byDay.get(r.day);
      if (!d) byDay.set(r.day, (d = { day: r.day, count: 0, ...(byTrack ? { byTrack: {} } : {}) }));
      d.count += r.n;
      if (r.dist !== null) d.distanceM = Math.round((d.distanceM ?? 0) + r.dist);
      if (d.byTrack) d.byTrack[r.track] = (d.byTrack[r.track] ?? 0) + r.n;
    }
    const items = [...byDay.values()].sort((a, b) => (desc ? b.day.localeCompare(a.day) : a.day.localeCompare(b.day)));
    const body: ListResponse<DayCount> = { items: items.slice(0, limit) };
    res.json(body);
  });

  /**
   * Day lines for a range (docs/10-timeline-and-playback.md#rendering-ranges): per track, per day,
   * parts of [lon, lat, t] (plus altitude with `alt=1`). LOD "auto" picks by span: ≤ 7 days hi,
   * ≤ 120 days mid, else lo.
   */
  r.get("/lines", requireUser, async (req, res) => {
    const user = userOf(req);
    const want = (queryStr(req, "tracks") ?? "").split(",").filter(isUuid);
    const readable = new Set(await readableTrackIds(ctx, user.id));
    const ids = want.filter((id) => readable.has(id));
    const from = queryInt(req, "from", true);
    const to = queryInt(req, "to", true);
    if (to <= from) throw badRequest("to must be after from");
    const span = to - from;
    const asked = queryStr(req, "lod");
    const lod: Lod =
      asked === "hi" || asked === "mid" || asked === "lo"
        ? asked
        : span <= 7 * DAY_MS
          ? "hi"
          : span <= 120 * DAY_MS
            ? "mid"
            : "lo";
    const bbox = (queryStr(req, "bbox") ?? "").split(",").map(Number);
    const params: unknown[] = [ids, from, to];
    let bboxSql = "";
    if (bbox.length === 4 && bbox.every(Number.isFinite)) {
      params.push(...bbox);
      bboxSql = " AND d.bbox && ST_MakeEnvelope($4, $5, $6, $7, 4326)";
    }
    const { rows } = await ctx.pool.query<{ track: string; day: string; line: string | null }>(
      `SELECT d.track_id AS track, to_char(d.day, 'YYYY-MM-DD') AS day, d.line_${lod} AS line
         FROM track_days d JOIN tracks t ON t.id = d.track_id AND t.active_version_id = d.version_id
        WHERE d.track_id = ANY($1::uuid[]) AND d.start_ts < ${TS("$3")} AND d.end_ts >= ${TS("$2")}${bboxSql}
        ORDER BY d.track_id, d.day`,
      params,
    );
    const digits = lod === "hi" ? 1e6 : 1e5;
    const round = (v: number) => Math.round(v * digits) / digits;
    const body: LinesResponse = { lod, tracks: Object.fromEntries(ids.map((id) => [id, { days: [] }])) };
    for (const r of rows) {
      if (!r.line) continue;
      const g = parseEwkb(r.line);
      const parts = (g.coords as number[][][]).map((part) =>
        part.map((c) => [round(c[0]!), round(c[1]!), Math.round(c[g.hasZ ? 3 : 2]!)] as [number, number, number]),
      );
      body.tracks[r.track]!.days.push({ day: r.day, parts });
    }
    // `alt=1`: each vertex's altitude, from the raw point at the same time (day lines keep only
    // position and time). One indexed lookup per track, only when elevation colouring asks for it.
    if (queryStr(req, "alt") === "1") {
      for (const [trackId, { days }] of Object.entries(body.tracks)) {
        const times = [...new Set(days.flatMap((d) => d.parts.flatMap((p) => p.map((c) => c[2]))))];
        if (times.length === 0) continue;
        const alts = await ctx.pool.query<{ t: number; alt: number }>(
          `SELECT (extract(epoch FROM ts) * 1000)::float8 AS t, altitude AS alt FROM points
            WHERE track_id = $1 AND ts = ANY($2::timestamptz[]) AND altitude IS NOT NULL`,
          [trackId, times.map((t) => new Date(t).toISOString())],
        );
        const byT = new Map(alts.rows.map((a) => [Math.round(a.t), Math.round(a.alt)]));
        for (const d of days)
          d.parts = d.parts.map((p) =>
            p.map((c) => {
              const alt = byT.get(c[2]);
              return alt === undefined ? [c[0], c[1], c[2]] : [c[0], c[1], c[2], alt];
            }),
          );
      }
    }
    res.json(body);
  });

  return r;
}
