// Runtime validation for untrusted edges only (docs/adr/0013-validation-at-edges.md).
// Imported via "@outside/shared/validators" so web/mobile bundles don't pull in zod unless needed.
import { z } from "zod";
import { INGEST_MAX_POINTS, NETWORK_TYPES, POINT_SOURCES } from "./constants";
import { type IngestPoint, type IngestRejectReason, MARKER_ICONS } from "./types";

/** Earliest accepted fix time (2000-01-01T00:00:00Z). */
export const INGEST_MIN_TS = 946_684_800_000;
/** Fixes may be at most this far in the future (clock skew allowance). */
export const INGEST_MAX_FUTURE_MS = 24 * 60 * 60 * 1000;

export const ingestBatchShape = z.object({
  points: z.array(z.unknown()).min(1).max(INGEST_MAX_POINTS),
});

export const ingestPointSchema = z.object({
  ts: z.number().int(),
  lat: z.number(),
  lon: z.number(),
  acc: z.number().nonnegative().optional(),
  alt: z.number().optional(),
  vacc: z.number().nonnegative().optional(),
  spd: z.number().nonnegative().optional(),
  brg: z.number().min(0).max(360).optional(),
  src: z.enum(POINT_SOURCES as [string, ...string[]]).optional(),
  batt: z.number().min(0).max(100).optional(),
  chg: z.boolean().optional(),
  net: z.enum(NETWORK_TYPES as [string, ...string[]]).optional(),
  act: z.string().max(64).optional(),
  actConf: z.number().min(0).max(100).optional(),
  metrics: z.record(z.string(), z.number()).optional(),
  extra: z.record(z.string(), z.unknown()).optional(),
});

export type PointCheck = { ok: true; point: IngestPoint } | { ok: false; reason: IngestRejectReason };

/** Validate one ingest point. Returns a specific reject reason so the client can dead-letter it. */
export function checkIngestPoint(raw: unknown, now: number = Date.now()): PointCheck {
  if (raw && typeof raw === "object") {
    const r = raw as Record<string, unknown>;
    for (const k of ["ts", "lat", "lon"] as const) {
      const v = r[k];
      if (typeof v === "number" && !Number.isFinite(v)) return { ok: false, reason: "not_finite" };
    }
  }
  const parsed = ingestPointSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, reason: "invalid" };
  const p = parsed.data as IngestPoint;
  if (p.lat < -90 || p.lat > 90) return { ok: false, reason: "lat_range" };
  if (p.lon < -180 || p.lon > 180) return { ok: false, reason: "lon_range" };
  if (p.ts > now + INGEST_MAX_FUTURE_MS) return { ok: false, reason: "ts_future" };
  if (p.ts < INGEST_MIN_TS) return { ok: false, reason: "ts_ancient" };
  return { ok: true, point: p };
}

// ---------- offline sync (docs/06-api.md#sync) ----------

export const SYNC_MAX_CHANGES = 500;

const lonLat = z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]);
const geoPoint = z.object({ type: z.literal("Point"), coordinates: lonLat });
const geoPolygon = z.object({ type: z.literal("Polygon"), coordinates: z.array(z.array(lonLat).min(4)).min(1) });
const optText = (max: number) => z.string().max(max).nullable().optional();
const collectionIds = z.array(z.uuid()).max(100).optional();

export const syncDataSchemas = {
  place: z.object({
    name: z.string().min(1).max(200),
    notes: optText(10_000),
    geom: z.union([geoPoint, geoPolygon]),
    radiusM: z.number().positive().max(100_000).nullable().optional(),
    source: z.string().max(40).optional(),
    externalIds: z.record(z.string(), z.string()).nullable().optional(),
    collectionIds,
  }),
  note: z.object({
    ts: z.number().int(),
    geom: geoPoint,
    title: optText(200),
    body: optText(50_000),
    placeId: z.uuid().nullable().optional(),
    collectionIds,
  }),
  collection: z.object({
    name: z.string().min(1).max(100),
    color: optText(16),
    icon: z.enum(MARKER_ICONS).nullable().optional(),
    folderId: z.uuid().nullable().optional(),
  }),
  folder: z.object({ name: z.string().min(1).max(100), color: optText(16) }),
} as const;

export const syncPushShape = z.object({
  changes: z
    .array(
      z.object({
        entity: z.enum(["place", "note", "collection", "folder"]),
        id: z.uuid(),
        op: z.enum(["upsert", "delete"]),
        updatedAt: z.number().int(),
        data: z.unknown().optional(),
      }),
    )
    .max(SYNC_MAX_CHANGES),
});
