import type { DeviceConfig, NetworkType, PointSource, Role, TrackSourceType } from "./types";

export const API_PREFIX = "/api/v1";

/** Header the web app sends on state-changing requests (CSRF guard, docs/05-auth-and-permissions.md). */
export const CLIENT_HEADER = "X-Outside-Client";
export const SESSION_COOKIE = "outside_session";
export const DEVICE_TOKEN_PREFIX = "od_";

export const ROLES: readonly Role[] = ["admin", "user"];
export const TRACK_SOURCE_TYPES: readonly TrackSourceType[] = ["phone", "import", "ha", "vehicle", "watch", "manual"];
export const POINT_SOURCES: readonly PointSource[] = [
  "gps",
  "fused",
  "network",
  "wifi",
  "cell",
  "passive",
  "manual",
  "unknown",
];
export const NETWORK_TYPES: readonly NetworkType[] = ["wifi", "cell", "none"];

export const INGEST_MAX_POINTS = 1000;
/** Max span for full-resolution point queries (GET /points). */
export const POINTS_MAX_SPAN_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Colours for new tracks: each new track takes one its owner isn't using yet, so up to 16 tracks
 * all look different. Readable on light and dark maps; none is the phone's unsent-fix magenta.
 */
export const TRACK_COLORS = [
  "#e8590c", // orange
  "#1c7ed6", // blue
  "#2f9e44", // green
  "#ae3ec9", // grape
  "#f08c00", // amber
  "#0c8599", // cyan
  "#e03131", // red
  "#5c940d", // olive
  "#7048e8", // violet
  "#d6336c", // pink
  "#099268", // teal
  "#364fc7", // indigo
  "#8c6d1f", // brown
  "#fab005", // yellow
  "#15aabf", // sky
  "#94d82d", // lime
] as const;

/** The first palette colour not in `used`; when all are taken, the least used one. */
export function pickTrackColor(used: readonly string[]): string {
  const n = new Map<string, number>(TRACK_COLORS.map((c) => [c, 0]));
  for (const c of used) {
    const k = c.toLowerCase();
    if (n.has(k)) n.set(k, n.get(k)! + 1);
  }
  let best: string = TRACK_COLORS[0];
  for (const c of TRACK_COLORS) if (n.get(c)! < n.get(best)!) best = c;
  return best;
}

export const DEFAULT_DEVICE_CONFIG: DeviceConfig = {
  mode: "auto",
  modes: {
    significant: { intervalS: 300, minDistanceM: 100 },
    move: { intervalS: 5, minDistanceM: 10 },
    auto: { moveSpeedMps: 1.5, stillMinutes: 5, stillRadiusM: 50 },
  },
  upload: { policy: "auto", minIntervalS: 60, batchSize: 500 },
  retainSentDays: 30,
  heartbeatMinutes: 30,
};
