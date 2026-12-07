// Coordinate and unit helpers shared by importers.
import type { IngestPoint, PointSource } from "@outside/shared";

const E7 = 1e7;

/**
 * Google E7 integers. Some old exports stored values above the int32 range as unsigned, so a
 * latitude above 90° or longitude above 180° wraps around by 2^32.
 */
export function fromE7(v: number, max: number): number {
  let n = v;
  if (n > max * E7) n -= 4_294_967_296;
  return n / E7;
}

/** "-33.8688°, 151.2093°" or "geo:-33.8688,151.2093" → [lat, lon]. */
export function parseLatLng(s: unknown): [number, number] | null {
  if (typeof s !== "string") return null;
  const m = /(-?\d+(?:\.\d+)?)\s*°?\s*,\s*(-?\d+(?:\.\d+)?)\s*°?/.exec(s.replace(/^geo:/, ""));
  if (!m) return null;
  const lat = Number(m[1]);
  const lon = Number(m[2]);
  return validLatLon(lat, lon) ? [lat, lon] : null;
}

/** Garmin FIT semicircles → degrees. */
export const semicircles = (v: number): number => (v * 180) / 2 ** 31;

export const validLatLon = (lat: number, lon: number): boolean =>
  Number.isFinite(lat) && Number.isFinite(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;

/** Treat exactly 0,0 as "no location" (Null Island is a common placeholder). */
export const isNullIsland = (lat: number, lon: number): boolean => lat === 0 && lon === 0;

export function parseTime(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? Math.round(v) : null;
  if (typeof v !== "string" || v === "") return null;
  if (/^\d+$/.test(v)) return Number(v);
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : t;
}

const num = (v: unknown): number | undefined => {
  const n = typeof v === "string" ? (v.trim() === "" ? NaN : Number(v)) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : undefined;
};

/** Build an IngestPoint, dropping optional fields that are out of range instead of rejecting the point. */
export function point(p: {
  ts: number;
  lat: number;
  lon: number;
  acc?: unknown;
  alt?: unknown;
  vacc?: unknown;
  spd?: unknown;
  brg?: unknown;
  src?: PointSource;
  batt?: unknown;
  chg?: boolean;
  net?: IngestPoint["net"];
  act?: string;
  actConf?: unknown;
  metrics?: Record<string, number>;
  extra?: Record<string, unknown>;
}): IngestPoint {
  const out: IngestPoint = { ts: Math.round(p.ts), lat: p.lat, lon: p.lon };
  const acc = num(p.acc);
  if (acc !== undefined && acc >= 0) out.acc = acc;
  const alt = num(p.alt);
  if (alt !== undefined) out.alt = alt;
  const vacc = num(p.vacc);
  if (vacc !== undefined && vacc >= 0) out.vacc = vacc;
  const spd = num(p.spd);
  if (spd !== undefined && spd >= 0) out.spd = spd;
  const brg = num(p.brg);
  if (brg !== undefined && brg >= 0 && brg <= 360) out.brg = brg;
  if (p.src) out.src = p.src;
  const batt = num(p.batt);
  if (batt !== undefined && batt >= 0 && batt <= 100) out.batt = batt;
  if (typeof p.chg === "boolean") out.chg = p.chg;
  if (p.net) out.net = p.net;
  if (p.act) out.act = p.act.slice(0, 64);
  const actConf = num(p.actConf);
  if (actConf !== undefined && actConf >= 0 && actConf <= 100) out.actConf = actConf;
  if (p.metrics && Object.keys(p.metrics).length > 0) out.metrics = p.metrics;
  if (p.extra && Object.keys(p.extra).length > 0) out.extra = p.extra;
  return out;
}

/** Drop undefined/null values so `extra` stays small. */
export function compact(o: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== "") out[k] = v;
  return out;
}

/** Haversine distance in metres. */
export function distanceM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6_371_008.8;
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
