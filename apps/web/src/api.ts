import { ApiClient, ApiError } from "@outside/shared";
import { notifications } from "@mantine/notifications";

/** Same-origin client. "web" sets X-Outside-Client, which the server's CSRF guard requires on writes. */
export const api = new ApiClient({ client: "web", credentials: "same-origin" });

export const qk = {
  setup: ["setup"] as const,
  me: ["me"] as const,
  mapConfig: ["map-config"] as const,
  tracks: ["tracks"] as const,
  trackContents: (id: string) => ["tracks", id, "contents"] as const,
  devices: ["devices"] as const,
  users: ["users"] as const,
  live: ["live"] as const,
  importers: ["importers"] as const,
  imports: ["imports"] as const,
  inbox: ["imports-inbox"] as const,
  /** Collections and folders, with counts. */
  collections: ["collections"] as const,
  /** One collection's GeoJSON. */
  collection: (id: string) => ["collection", id] as const,
  /** One place or note as GeoJSON (`?place=` / `?note=`). */
  places: (q: object) => ["places", q] as const,
  segments: (trackId: string, day: string) => ["segments", trackId, day] as const,
  days: (tracks: string[], from: number, to: number) => ["days", tracks.join(","), from, to] as const,
  points: (trackId: string, day: string) => ["points", trackId, day] as const,
};

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error) return err.message;
  return String(err);
}

export function notifyError(err: unknown, title = "Something went wrong"): void {
  notifications.show({ color: "red", title, message: errorMessage(err) });
}
