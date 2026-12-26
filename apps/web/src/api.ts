import { ApiClient, ApiError, type Lod } from "@outside/shared";
import { notifications } from "@mantine/notifications";

/** Same-origin client. "web" sets X-Outside-Client, which the server's CSRF guard requires on writes. */
export const api = new ApiClient({ client: "web", credentials: "same-origin" });

/**
 * Every query key. Keys nest, so invalidating a prefix refreshes everything under it: `tracks` covers each
 * track's settings and summaries, `collections` everything in collections. A track's data over a range
 * (points, lines, visits) has keys of its own, so a live upload's refresh of the track list doesn't
 * refetch all of it.
 */
export const qk = {
  setup: ["setup"] as const,
  healthSummary: ["health-summary"] as const,
  me: ["me"] as const,
  mapConfig: ["map-config"] as const,
  users: ["users"] as const,
  userDirectory: ["user-directory"] as const,
  live: ["live"] as const,
  importers: ["importers"] as const,
  imports: ["imports"] as const,
  inbox: ["imports-inbox"] as const,
  devices: ["devices"] as const,
  /** Its own key: refetching it makes a new code. */
  pairingCode: (deviceId: string) => ["pairing-code", deviceId] as const,

  tracks: ["tracks"] as const,
  track: (id: string) => ["tracks", id] as const,
  trackContents: (id: string) => ["tracks", id, "contents"] as const,
  trackAccess: (id: string) => ["tracks", id, "access"] as const,
  processing: (id: string) => ["tracks", id, "processing"] as const,
  versions: (id: string) => ["tracks", id, "versions"] as const,
  overrides: (id: string) => ["tracks", id, "overrides"] as const,

  allPoints: ["points"] as const,
  /** A track's points over a range; without one, every range (live uploads refresh them). */
  points: (trackId: string, range?: string) =>
    range === undefined ? (["points", trackId] as const) : (["points", trackId, range] as const),
  pointDetails: ["point-detail"] as const,
  pointDetail: (trackId: string, ts: number) => ["point-detail", trackId, ts] as const,
  allSegments: ["segments"] as const,
  segments: (trackId: string, range: string, source: "imported" | "all" = "imported") =>
    ["segments", trackId, source, range] as const,
  lines: (trackIds: string[], from: number, to: number, lod: Lod, alt: boolean) =>
    ["lines", trackIds.join(","), from, to, lod, alt] as const,
  days: (trackIds: string[], from?: number, to?: number) => ["days", trackIds.join(","), from, to] as const,
  /** The processing editor's range: raw points with flags, and the active version's points and segments. */
  editor: (trackId: string, what: "raw" | "points" | "segments", from?: number, to?: number, version?: string | null) =>
    ["editor", trackId, what, from, to, version] as const,

  collections: ["collections"] as const,
  /** One collection as GeoJSON. */
  collection: (id: string) => ["collections", id] as const,
  /** One place or note as GeoJSON (the map's `?place=` / `?note=`). */
  item: (q: { place?: string; note?: string }) => ["collections", "item", q] as const,
  placeList: (q: object) => ["collections", "places", q] as const,
  noteList: (q: object) => ["collections", "notes", q] as const,
  featureList: (q: object) => ["collections", "features", q] as const,
  placeDetail: (id: string) => ["collections", "place", id] as const,
};

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error) return err.message;
  return String(err);
}

export function notifyError(err: unknown, title = "Something went wrong"): void {
  notifications.show({ color: "red", title, message: errorMessage(err) });
}
