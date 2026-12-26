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

/** `format` of an Outside track export file (`TrackExportFile`). */
export const TRACK_EXPORT_FORMAT = "outside-track";
/**
 * Import source key of an exported track. Importing the file again finds the track the first import
 * created; on the server that exported it, the original track.
 */
export const trackExportOrigin = (trackId: string): string => `outside:track:${trackId}`;
/** The original track's id in a `trackExportOrigin` key, else null. */
export function trackExportOriginId(key: string): string | null {
  const m = /^outside:track:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(key);
  return m ? m[1]!.toLowerCase() : null;
}

export const INGEST_MAX_POINTS = 1000;
/** Per `POST /ingest/readings` batch. */
export const INGEST_MAX_READINGS = 1000;
/** Per `POST /ingest/health` batch (the 5 MB body limit is reached first by long series). */
export const INGEST_MAX_HEALTH = 1000;
/** Max span for `GET /health-data`. */
export const HEALTH_MAX_SPAN_MS = 31 * 24 * 60 * 60 * 1000;
/** How far ahead of the server's clock a client's time may be (ingest fixes, sync edits): clock skew. */
export const MAX_FUTURE_MS = 24 * 60 * 60 * 1000;
/** A point place's radius unless it says otherwise (metres): visits within it are matched to it. */
export const DEFAULT_PLACE_RADIUS_M = 75;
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
  collect: {
    battery: true,
    network: true,
    pressure: true,
    stillMinutes: 15,
    health: {
      steps: { on: false, sources: [] },
      hr: { on: false, sources: [] },
      history: false,
      send: "hourly",
    },
  },
};

/** A stored config with defaults for the settings it was saved without (added since). */
export function withConfigDefaults(config: Partial<DeviceConfig> | null | undefined): DeviceConfig {
  const d = DEFAULT_DEVICE_CONFIG;
  const collect = config?.collect;
  return {
    ...d,
    ...config,
    collect: { ...d.collect, ...collect, health: { ...d.collect.health, ...collect?.health } },
  };
}
