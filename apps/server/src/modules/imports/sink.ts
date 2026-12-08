// The server side of ImportSink (docs/08-importers.md#lifecycle): resolves each source to a track,
// writes idempotently (re-imports report duplicates), stamps import_id on everything for undo.
import type {
  CollectionTarget,
  GeoFeature,
  ImportSink,
  NormalisedActivity,
  NormalisedPlace,
  NormalisedSegment,
  TrackSettings,
} from "@outside/importers";
import { isPresetId, resolveConfig, toStored } from "@outside/pipeline";
import {
  trackExportOriginId,
  type AnalysisSource,
  type ImportRecordKind,
  type ImportStats,
  type IngestPoint,
  type ProcessingConfig,
  type ProcessingStageConfig,
  type RunSection,
  type SourceTarget,
  type TrackSourceType,
} from "@outside/shared";
import { checkIngestPoint } from "@outside/shared/validators";
import type { AppContext } from "../../context";
import type { UserRow } from "../../db/schema";
import { COLOR_RE } from "../../lib/body";
import { newId } from "../../lib/ids";
import { insertTrack, requireTrackAccess } from "../tracks/service";

const TS = (p: string) => `timestamptz 'epoch' + ${p}::bigint * interval '1 millisecond'`;
const SAMPLE_MAX = 20;
/** Lists of favourites: a new one gets a star as its marker. */
const STARRED_RE = /^(saved places|starred)/i;

const INSERT_POINTS = `
INSERT INTO points (track_id, ts, geom, accuracy, altitude, vertical_accuracy, speed, bearing,
                    source, battery, charging, network, activity, activity_confidence, metrics, extra, import_id)
SELECT $1, ${TS("u.t")}, ST_SetSRID(ST_MakePoint(u.lon, u.lat), 4326),
       u.acc, u.alt, u.vacc, u.spd, u.brg, u.src, u.batt, u.chg, u.net, u.act, u.act_conf,
       u.metrics::jsonb, u.extra::jsonb, $18
FROM unnest($2::bigint[], $3::float8[], $4::float8[], $5::real[], $6::real[], $7::real[], $8::real[], $9::real[],
            $10::text[], $11::smallint[], $12::boolean[], $13::text[], $14::text[], $15::smallint[],
            $16::text[], $17::text[])
     AS u(t, lat, lon, acc, alt, vacc, spd, brg, src, batt, chg, net, act, act_conf, metrics, extra)
ON CONFLICT (track_id, ts) DO NOTHING`;

const n = <T>(v: T | undefined): T | null => (v === undefined ? null : v);
const json = (v: unknown): string | null => (v === undefined || v === null ? null : JSON.stringify(v));
const round = (v: number | undefined): number | null => (v === undefined ? null : Math.round(v));

/**
 * The track an origin key lands on: through track_origins, or for an Outside track export on the
 * server that exported it, the original track (if the importer owns it).
 */
export async function originTrackOf(ctx: AppContext, ownerId: string, key: string): Promise<string | null> {
  const { rows } = await ctx.pool.query<{ track_id: string }>(
    `SELECT track_id FROM track_origins WHERE owner_id = $1 AND origin_key = $2
     UNION ALL
     SELECT id FROM tracks WHERE owner_id = $1 AND id = $3::uuid
     LIMIT 1`,
    [ownerId, key, trackExportOriginId(key)],
  );
  return rows[0]?.track_id ?? null;
}

export function emptyStats(): ImportStats {
  return {
    inserted: {},
    duplicates: {},
    rejected: 0,
    rejectedSamples: [],
    unresolved: 0,
    unresolvedSamples: [],
    filtered: 0,
    trackIds: [],
    createdTrackIds: [],
  };
}

/** State shared by every section of one run: stats and the owner's places, folders and collections (for de-duplication). */
export class RunState {
  readonly stats = emptyStats();
  private placeKeys: Map<string, string> | null = null;
  private folders = new Map<string, string>();
  private collections = new Map<string, string>();
  /** Group id → its track, shared by every section of the run (docs/adr/0015). */
  private groupTracks = new Map<string, Promise<string>>();

  constructor(
    readonly ctx: AppContext,
    readonly importId: string,
    readonly owner: UserRow,
    readonly filter: { from?: number; to?: number },
  ) {}

  /** The track an origin key already lands on (from an earlier import or this run). */
  async originTrack(key: string): Promise<string | null> {
    return originTrackOf(this.ctx, this.owner.id, key);
  }

  /** Route an origin key to a track from now on (an explicit choice in a run wins over earlier ones). */
  async setOrigin(key: string, trackId: string): Promise<void> {
    await this.ctx.pool.query(
      `INSERT INTO track_origins (owner_id, origin_key, track_id) VALUES ($1, $2, $3)
       ON CONFLICT (owner_id, origin_key) DO UPDATE SET track_id = EXCLUDED.track_id`,
      [this.owner.id, key, trackId],
    );
  }

  /** The one track for a group: created on first use (or found through a member's origin key). */
  groupTrack(group: string, create: () => Promise<string>): Promise<string> {
    let p = this.groupTracks.get(group);
    if (!p) {
      p = create();
      this.groupTracks.set(group, p);
    }
    return p;
  }

  /**
   * Of the tracks this run touched, the one recording around a time (for records without a device,
   * e.g. Semantic History visits Google didn't attribute). Null when none has points within an hour.
   */
  async trackAt(startTs: number, endTs: number): Promise<string | null> {
    if (this.stats.trackIds.length === 0) return null;
    const { rows } = await this.ctx.pool.query<{ track_id: string }>(
      `SELECT track_id FROM points
        WHERE track_id = ANY($1::uuid[])
          AND ts BETWEEN ${TS("$2")} - interval '1 hour' AND ${TS("$3")} + interval '1 hour'
        GROUP BY track_id ORDER BY count(*) DESC LIMIT 1`,
      [this.stats.trackIds, startTs, endTs],
    );
    return rows[0]?.track_id ?? null;
  }

  add(kind: ImportRecordKind, inserted: number, duplicates: number): void {
    if (inserted) this.stats.inserted[kind] = (this.stats.inserted[kind] ?? 0) + inserted;
    if (duplicates) this.stats.duplicates[kind] = (this.stats.duplicates[kind] ?? 0) + duplicates;
  }

  reject(reason: string, detail?: string): void {
    this.stats.rejected++;
    if (this.stats.rejectedSamples.length < SAMPLE_MAX) this.stats.rejectedSamples.push({ reason, detail });
  }

  unresolve(label: string, reason: string): void {
    this.stats.unresolved++;
    if (this.stats.unresolvedSamples.length < 50) this.stats.unresolvedSamples.push({ label, reason });
  }

  inRange(ts: number, end = ts): boolean {
    const { from, to } = this.filter;
    return !((from !== undefined && end < from) || (to !== undefined && ts > to));
  }

  async touch(trackId: string, created = false): Promise<void> {
    const known = this.stats.trackIds.includes(trackId);
    if (!known) this.stats.trackIds.push(trackId);
    if (created) this.stats.createdTrackIds.push(trackId);
    if (known && !created) return;
    // Stored straight away, so a run a restart cut short can still be rolled back.
    await this.ctx.pool.query("UPDATE imports SET stats = $2 WHERE id = $1", [
      this.importId,
      JSON.stringify(this.stats),
    ]);
  }

  /** Key used to recognise a place we already have: the Google place ID, else source + name + position. */
  static placeKey(p: {
    source: string;
    name: string;
    lat: number;
    lon: number;
    googlePlaceId?: string | null;
  }): string {
    return p.googlePlaceId
      ? `g:${p.googlePlaceId}`
      : `${p.source}|${p.name.toLowerCase()}|${p.lat.toFixed(5)},${p.lon.toFixed(5)}`;
  }

  async placeIds(): Promise<Map<string, string>> {
    if (this.placeKeys) return this.placeKeys;
    const { rows } = await this.ctx.pool.query<{
      id: string;
      source: string;
      name: string;
      gid: string | null;
      lat: number;
      lon: number;
    }>(
      `SELECT id, source, name, external_ids->>'googlePlaceId' AS gid,
              ST_Y(ST_PointOnSurface(geom)) AS lat, ST_X(ST_PointOnSurface(geom)) AS lon
         FROM places WHERE owner_id = $1 AND deleted_at IS NULL`,
      [this.owner.id],
    );
    this.placeKeys = new Map(rows.map((r) => [RunState.placeKey({ ...r, googlePlaceId: r.gid }), r.id]));
    return this.placeKeys;
  }

  /** Find or create a folder and a collection in it by name, owner-wide; created rows carry the import_id. */
  async collectionId(folder: string, name: string): Promise<string> {
    const key = `${folder}\u0000${name}`;
    const cached = this.collections.get(key);
    if (cached) return cached;
    let folderId = this.folders.get(folder);
    if (!folderId) {
      const found = await this.ctx.pool.query<{ id: string }>(
        "SELECT id FROM folders WHERE owner_id = $1 AND name = $2 AND deleted_at IS NULL LIMIT 1",
        [this.owner.id, folder],
      );
      folderId = found.rows[0]?.id ?? newId();
      if (!found.rows[0]) {
        await this.ctx.pool.query(
          "INSERT INTO folders (id, owner_id, updated_at, name, import_id) VALUES ($1, $2, now(), $3, $4)",
          [folderId, this.owner.id, folder, this.importId],
        );
      }
      this.folders.set(folder, folderId);
    }
    const found = await this.ctx.pool.query<{ id: string }>(
      "SELECT id FROM collections WHERE owner_id = $1 AND folder_id = $2 AND name = $3 AND deleted_at IS NULL LIMIT 1",
      [this.owner.id, folderId, name],
    );
    const id = found.rows[0]?.id ?? newId();
    if (!found.rows[0]) {
      await this.ctx.pool.query(
        "INSERT INTO collections (id, owner_id, updated_at, name, folder_id, import_id, icon) VALUES ($1, $2, now(), $3, $4, $5, $6)",
        [id, this.owner.id, name, folderId, this.importId, STARRED_RE.test(name) ? "star" : null],
      );
    }
    this.collections.set(key, id);
    return id;
  }

  /** Insert a place unless we already have it; returns its id either way. */
  async place(p: NormalisedPlace): Promise<string> {
    const ids = await this.placeIds();
    const key = RunState.placeKey({ ...p, googlePlaceId: p.externalIds?.googlePlaceId });
    const collectionIds: string[] = [];
    for (const c of p.collections ?? []) collectionIds.push(await this.collectionId(c.folder, c.collection));
    const existing = ids.get(key);
    if (existing) {
      // Same place again (re-import, or saved in several lists): add any new collections, and keep what this
      // source says about it too (its fields win where both have one; the earliest source time stays).
      // A style from the source only fills what the place's own style doesn't set (yours wins), so
      // re-importing a My Maps file brings its icons to pins imported before icons were kept.
      await this.ctx.pool.query(
        `UPDATE places SET collection_ids = ARRAY(SELECT DISTINCT unnest(collection_ids || $2::uuid[])),
                           details = CASE WHEN $3::jsonb IS NULL THEN details ELSE COALESCE(details, '{}') || $3::jsonb END,
                           source_ts = LEAST(source_ts, ${TS("$4")}),
                           style = CASE WHEN $5::jsonb IS NULL THEN style ELSE $5::jsonb || COALESCE(style, '{}') END,
                           updated_at = now(), seq = nextval('sync_seq')
          WHERE id = $1 AND (NOT (collection_ids @> $2::uuid[])
                 OR ($3::jsonb IS NOT NULL AND NOT COALESCE(details, '{}') @> $3::jsonb)
                 OR ($4::bigint IS NOT NULL AND source_ts IS DISTINCT FROM LEAST(source_ts, ${TS("$4")}))
                 OR ($5::jsonb IS NOT NULL AND NOT COALESCE(style, '{}') ?& ARRAY(SELECT jsonb_object_keys($5::jsonb))))`,
        [existing, collectionIds, json(p.details), p.ts ?? null, json(p.style)],
      );
      this.add("places", 0, 1);
      return existing;
    }
    const id = newId();
    await this.ctx.pool.query(
      `INSERT INTO places (id, owner_id, updated_at, name, notes, geom, radius_m, source, external_ids, collection_ids, import_id,
                           details, source_ts, style)
       VALUES ($1, $2, now(), $3, $4, ST_SetSRID(ST_MakePoint($5, $6), 4326), $7, $8, $9::jsonb, $10::uuid[], $11,
               $12::jsonb, ${TS("$13")}, $14::jsonb)`,
      [
        id,
        this.owner.id,
        p.name.slice(0, 200),
        p.notes ?? null,
        p.lon,
        p.lat,
        p.radiusM ?? 75,
        p.source,
        json(p.externalIds),
        collectionIds,
        this.importId,
        json(p.details),
        p.ts ?? null,
        json(p.style),
      ],
    );
    ids.set(key, id);
    this.add("places", 1, 0);
    return id;
  }
}

/** The sink one importer section writes through. */
export class ServerSink implements ImportSink {
  private readonly targets = new Map<string, Promise<string | null>>();
  /** Source keys whose points share a track with other sources: their key is kept in points.extra. */
  private readonly tagged = new Set<string>();

  constructor(
    private readonly run: RunState,
    private readonly section: RunSection,
    /** Sources from analysis: name and type tracks for sources the run request didn't map. */
    private readonly sources: Map<string, AnalysisSource>,
    private readonly defaultSourceType: TrackSourceType,
    /** The importer's processing preset, for tracks of its own source type. */
    private readonly preset?: string,
  ) {}

  /** Track for a source key (null = the section's default target). Cached per key. */
  private track(key: string | null): Promise<string | null> {
    const k = key ?? "\u0000default";
    let p = this.targets.get(k);
    if (!p) {
      p = this.resolve(key);
      this.targets.set(k, p);
    }
    return p;
  }

  private async resolve(key: string | null): Promise<string | null> {
    const ctx = this.run.ctx;
    const owner = this.run.owner;
    const target: SourceTarget | undefined =
      key === null ? this.section.defaultTarget : (this.section.mapping[key] ?? undefined);
    if (target?.kind === "skip") return null;
    // Records without a device never create a track (docs/adr/0016-tracks-hold-points.md).
    if (key === null && target?.kind !== "existing") return null;
    if (target?.kind === "existing") {
      await requireTrackAccess(ctx, owner, target.trackId, "write");
      if (key !== null) {
        await this.run.setOrigin(key, target.trackId);
        this.tagged.add(key);
      }
      await this.run.touch(target.trackId);
      return target.trackId;
    }
    const create = async (name: string, sourceType: TrackSourceType, color?: string): Promise<string> => {
      const preset = sourceType === this.defaultSourceType ? this.preset : undefined;
      const t = await insertTrack(ctx.db, owner.id, {
        name: name.slice(0, 100),
        sourceType,
        color,
        originKey: key,
        preset,
      });
      await this.run.touch(t.id, true);
      return t.id;
    };
    // Already routed (a re-import, or another section of this run created it).
    const known = key !== null ? await this.run.originTrack(key) : null;
    if (target?.kind === "new" && target.group) {
      // Sources sharing a group share one track; remember the source on each point.
      if (key !== null) this.tagged.add(key);
      const trackId = await this.run.groupTrack(target.group, async () => {
        const existing = known ?? (await this.groupMemberTrack(target.group!));
        return existing ?? create(target.name, target.sourceType, target.color);
      });
      if (key !== null && known !== trackId) await this.run.setOrigin(key, trackId);
      await this.run.touch(trackId);
      return trackId;
    }
    if (known) {
      await this.run.touch(known);
      return known;
    }
    const found = this.sources.get(key ?? "");
    const trackId = await create(
      target?.kind === "new" ? target.name : (found?.label ?? key ?? "Import"),
      target?.kind === "new" ? target.sourceType : (found?.suggestedSourceType ?? this.defaultSourceType),
      target?.kind === "new" ? target.color : undefined,
    );
    if (key !== null) await this.run.setOrigin(key, trackId);
    return trackId;
  }

  /** A track any member of this group already lands on (re-importing a grouped export). */
  private async groupMemberTrack(group: string): Promise<string | null> {
    for (const [k, t] of Object.entries(this.section.mapping)) {
      if (t.kind === "new" && t.group === group) {
        const found = await this.run.originTrack(k);
        if (found) return found;
      }
    }
    return null;
  }

  async trackSettings(sourceKey: string, s: TrackSettings): Promise<void> {
    const trackId = await this.track(sourceKey);
    // Only a track this run made takes the file's settings; one that already existed keeps its own.
    if (!trackId || !this.run.stats.createdTrackIds.includes(trackId)) return;
    const pool = this.run.ctx.pool;
    const target = this.section.mapping[sourceKey];
    const color = target?.kind === "new" && target.color ? null : s.color && COLOR_RE.test(s.color) ? s.color : null;
    const p = s.processing as Partial<ProcessingConfig> | null | undefined;
    const processing =
      p && typeof p === "object" && isPresetId(p.preset)
        ? toStored(
            resolveConfig({
              preset: p.preset,
              stages: (Array.isArray(p.stages) ? (p.stages as unknown[]) : []).filter(
                (x): x is ProcessingStageConfig => typeof (x as { id?: unknown } | null)?.id === "string",
              ),
            }),
          )
        : null;
    await pool.query(
      `UPDATE tracks SET color = COALESCE($2, color), icon = COALESCE($3, icon),
                         processing = COALESCE($4::jsonb, processing), updated_at = now()
        WHERE id = $1`,
      [trackId, color, s.icon ?? null, processing ? JSON.stringify(processing) : null],
    );
    // Other sources that fed the track find it too, unless they already lead to a track here.
    const origins = (s.origins ?? []).filter((k) => k !== sourceKey);
    if (origins.length > 0) {
      await pool.query(
        `INSERT INTO track_origins (owner_id, origin_key, track_id)
         SELECT $1, k, $2 FROM unnest($3::text[]) AS k ON CONFLICT DO NOTHING`,
        [this.run.owner.id, trackId, origins],
      );
    }
    // Two exports of one track in the same upload land on the same new track: add each override once.
    for (const o of s.overrides ?? []) {
      await pool.query(
        `INSERT INTO track_overrides (id, track_id, from_ts, to_ts, action, note, created_by)
         SELECT $1::uuid, $2::uuid, ${TS("$3")}, ${TS("$4")}, $5::text, $6::text, $7::uuid
          WHERE NOT EXISTS (SELECT 1 FROM track_overrides
                             WHERE track_id = $2::uuid AND from_ts = ${TS("$3")} AND to_ts = ${TS("$4")}
                               AND action = $5::text)`,
        [newId(), trackId, o.fromTs, o.toTs, o.action, o.note, this.run.owner.id],
      );
    }
  }

  async points(sourceKey: string, batch: IngestPoint[]): Promise<void> {
    const trackId = await this.track(sourceKey);
    if (!trackId) return;
    const now = Date.now();
    const tag = this.tagged.has(sourceKey);
    const valid: IngestPoint[] = [];
    for (const raw of batch) {
      if (!this.run.inRange(raw.ts)) {
        this.run.stats.filtered++;
        continue;
      }
      const r = checkIngestPoint(raw, now);
      // A point that already names its source (one from an Outside export of a track that held
      // several) keeps it: that key says more than the file's.
      if (r.ok) valid.push(tag ? { ...r.point, extra: { source: sourceKey, ...r.point.extra } } : r.point);
      else this.run.reject(r.reason, new Date(raw.ts).toISOString());
    }
    if (valid.length === 0) return;
    const res = await this.run.ctx.pool.query(INSERT_POINTS, [
      trackId,
      valid.map((p) => p.ts),
      valid.map((p) => p.lat),
      valid.map((p) => p.lon),
      valid.map((p) => n(p.acc)),
      valid.map((p) => n(p.alt)),
      valid.map((p) => n(p.vacc)),
      valid.map((p) => n(p.spd)),
      valid.map((p) => n(p.brg)),
      valid.map((p) => n(p.src)),
      valid.map((p) => round(p.batt)),
      valid.map((p) => n(p.chg)),
      valid.map((p) => n(p.net)),
      valid.map((p) => n(p.act)),
      valid.map((p) => round(p.actConf)),
      valid.map((p) => json(p.metrics)),
      valid.map((p) => json(p.extra)),
      this.run.importId,
    ]);
    const inserted = res.rowCount ?? 0;
    this.run.add("points", inserted, valid.length - inserted);
  }

  async segments(sourceKey: string | null, batch: NormalisedSegment[]): Promise<void> {
    // Without a device: attach each to the track that was recording then (unless turned off).
    if (sourceKey === null && this.section.options.attachByTime !== false) {
      const rest: NormalisedSegment[] = [];
      for (const s of batch) {
        const t = await this.run.trackAt(s.startTs, s.endTs);
        if (t) await this.writeSegments(t, [s]);
        else rest.push(s);
      }
      if (rest.length === 0) return;
      batch = rest;
    }
    const trackId = await this.track(sourceKey);
    if (!trackId) {
      const why =
        sourceKey === null ? "no device, and no track was recording at the time" : "no track chosen for this segment";
      for (const s of batch) this.run.unresolve(new Date(s.startTs).toISOString(), why);
      return;
    }
    await this.writeSegments(trackId, batch);
  }

  private async writeSegments(trackId: string, batch: NormalisedSegment[]): Promise<void> {
    for (const s of batch) {
      if (!this.run.inRange(s.startTs, s.endTs)) {
        this.run.stats.filtered++;
        continue;
      }
      if (!(s.endTs >= s.startTs)) {
        this.run.reject("segment_times", new Date(s.startTs).toISOString());
        continue;
      }
      const placeId = s.place ? await this.run.place(s.place) : null;
      const res = await this.run.ctx.pool.query(
        `INSERT INTO segments (id, track_id, source, kind, start_ts, end_ts, geom, mode, mode_confidence, distance_m,
                               place_id, import_id, stats)
         VALUES ($1, $2, 'import', $3, ${TS("$4")}, ${TS("$5")},
                 CASE WHEN $6::text IS NULL THEN NULL ELSE ST_SetSRID(ST_GeomFromGeoJSON($6), 4326) END,
                 $7, $8, $9, $10, $11, $12::jsonb)
         ON CONFLICT (track_id, kind, start_ts) WHERE source = 'import' DO NOTHING`,
        [
          newId(),
          trackId,
          s.kind,
          s.startTs,
          s.endTs,
          json(s.geom),
          s.mode ?? null,
          s.modeConfidence ?? null,
          s.distanceM ?? null,
          placeId,
          this.run.importId,
          json(s.stats),
        ],
      );
      this.run.add("segments", res.rowCount ?? 0, 1 - (res.rowCount ?? 0));
    }
  }

  async activity(sourceKey: string, a: NormalisedActivity): Promise<void> {
    const trackId = await this.track(sourceKey);
    if (!trackId) return;
    if (!this.run.inRange(a.startTs, a.endTs)) {
      this.run.stats.filtered++;
      return;
    }
    const res = await this.run.ctx.pool.query(
      `INSERT INTO activities (id, track_id, import_id, external_id, name, sport, start_ts, end_ts, distance_m,
                               duration_s, moving_s, elevation_gain_m, stats, source_file)
       VALUES ($1, $2, $3, $4, $5, $6, ${TS("$7")}, ${TS("$8")}, $9, $10, $11, $12, $13::jsonb, $14)
       ON CONFLICT (track_id, external_id) WHERE external_id IS NOT NULL DO NOTHING`,
      [
        newId(),
        trackId,
        this.run.importId,
        a.externalId ?? `${a.sport}:${a.startTs}`,
        a.name ?? null,
        a.sport,
        a.startTs,
        a.endTs,
        a.distanceM ?? null,
        a.durationS ?? null,
        a.movingS ?? null,
        a.elevationGainM ?? null,
        json(a.stats),
        a.sourceFile ?? null,
      ],
    );
    this.run.add("activities", res.rowCount ?? 0, 1 - (res.rowCount ?? 0));
  }

  async places(batch: NormalisedPlace[]): Promise<void> {
    for (const p of batch) await this.run.place(p);
  }

  /** An untimed file's collection: points become its places, lines and areas belong to it. */
  async features(target: CollectionTarget, batch: GeoFeature[]): Promise<void> {
    const collectionId = await this.run.collectionId(target.folder, target.collection);
    for (const f of batch) {
      const props = f.properties ?? {};
      // The importer's style hint (a My Maps colour and icon), else a colour property of the source's.
      const color =
        f.style?.color && COLOR_RE.test(f.style.color)
          ? f.style.color
          : typeof props.color === "string" && COLOR_RE.test(props.color)
            ? props.color
            : undefined;
      if (f.geometry.type === "Point") {
        const [lon, lat] = (f.geometry.coordinates as number[] | undefined) ?? [];
        if (typeof lat !== "number" || typeof lon !== "number" || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
          this.run.reject("invalid_geometry", "point without valid coordinates");
          continue;
        }
        await this.run.place({
          name: typeof props.name === "string" && props.name ? props.name : "Pin",
          notes: typeof props.description === "string" && props.description ? props.description : null,
          lat,
          lon,
          source: target.placeSource,
          collections: [{ folder: target.folder, collection: target.collection }],
          details: { ...props },
          style:
            color || f.style?.icon
              ? { ...(color ? { color } : {}), ...(f.style?.icon ? { icon: f.style.icon } : {}) }
              : null,
        });
        continue;
      }
      try {
        // The same line or area (its geometry) already in this collection is a duplicate; anything new
        // the source says about it now (e.g. a field an older import didn't keep) joins its properties.
        const geom = JSON.stringify(f.geometry);
        const found = await this.run.ctx.pool.query<{ id: string }>(
          `SELECT id FROM collection_features
            WHERE collection_id = $1 AND geom = ST_SetSRID(ST_GeomFromGeoJSON($2), 4326) LIMIT 1`,
          [collectionId, geom],
        );
        if (found.rows[0]) {
          await this.run.ctx.pool.query(
            `UPDATE collection_features SET properties = COALESCE(properties, '{}') || $2::jsonb
              WHERE id = $1 AND NOT COALESCE(properties, '{}') @> $2::jsonb`,
            [found.rows[0].id, JSON.stringify(props)],
          );
          this.run.add("features", 0, 1);
          continue;
        }
        await this.run.ctx.pool.query(
          `INSERT INTO collection_features (id, owner_id, collection_id, geom, properties, style, import_id)
           VALUES ($1, $2, $3, ST_SetSRID(ST_GeomFromGeoJSON($4), 4326), $5::jsonb, $6::jsonb, $7)`,
          [
            newId(),
            this.run.owner.id,
            collectionId,
            geom,
            JSON.stringify(props),
            color ? JSON.stringify({ color }) : null,
            this.run.importId,
          ],
        );
        this.run.add("features", 1, 0);
      } catch (err) {
        this.run.reject("invalid_geometry", err instanceof Error ? err.message.slice(0, 200) : undefined);
      }
    }
  }

  unresolved(label: string, reason: string): void {
    this.run.unresolve(label, reason);
  }

  rejected(reason: string, detail?: string): void {
    this.run.reject(reason, detail);
  }
}
