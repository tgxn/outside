import { defaultProcessing, isPresetId, presetForSource } from "@outside/pipeline";
import { pickTrackColor, type Track, type TrackAccess, type TrackSourceType } from "@outside/shared";
import { and, asc, eq, or } from "drizzle-orm";
import type { AppContext } from "../../context";
import type { DbOrTx } from "../../db/client";
import { devices, trackAccess, tracks, type TrackRow, type UserRow } from "../../db/schema";
import { forbidden, notFound } from "../../lib/errors";
import { newId } from "../../lib/ids";

const RANK: Record<TrackAccess, number> = { read: 1, write: 2, owner: 3 };

export function toTrackDto(t: TrackRow, access: TrackAccess, deviceId: string | null): Track {
  return {
    id: t.id,
    ownerId: t.ownerId,
    name: t.name,
    sourceType: t.sourceType,
    originKey: t.originKey,
    color: t.color,
    icon: t.icon,
    haPublish: t.haPublish,
    pointCount: t.pointCount,
    firstTs: t.firstTs?.getTime() ?? null,
    lastTs: t.lastTs?.getTime() ?? null,
    activeVersionId: t.activeVersionId,
    processing: { preset: t.processing.preset, custom: t.processing.stages.length > 0 },
    access,
    deviceId,
    createdAt: t.createdAt.getTime(),
    updatedAt: t.updatedAt.getTime(),
  };
}

/** Tracks the user owns or that are shared with them, each with its owning device (if any). */
export async function listTracksForUser(ctx: AppContext, userId: string): Promise<Track[]> {
  const rows = await ctx.db
    .select({ track: tracks, access: trackAccess.access, deviceId: devices.id })
    .from(tracks)
    .leftJoin(trackAccess, and(eq(trackAccess.trackId, tracks.id), eq(trackAccess.userId, userId)))
    .leftJoin(devices, eq(devices.trackId, tracks.id))
    .where(or(eq(tracks.ownerId, userId), eq(trackAccess.userId, userId)))
    .orderBy(asc(tracks.createdAt));
  return rows.map((r) => toTrackDto(r.track, r.track.ownerId === userId ? "owner" : (r.access ?? "read"), r.deviceId));
}

export async function readableTrackIds(ctx: AppContext, userId: string): Promise<string[]> {
  return (await listTracksForUser(ctx, userId)).map((t) => t.id);
}

/**
 * Load a track and check the caller's access. No access at all → 404 (don't leak existence);
 * insufficient access → 403. Admins are NOT implicitly granted data access (docs/05).
 */
export async function requireTrackAccess(
  ctx: AppContext,
  user: UserRow,
  trackId: string,
  need: TrackAccess,
): Promise<{ track: TrackRow; access: TrackAccess; deviceId: string | null }> {
  const [row] = await ctx.db
    .select({ track: tracks, access: trackAccess.access, deviceId: devices.id })
    .from(tracks)
    .leftJoin(trackAccess, and(eq(trackAccess.trackId, tracks.id), eq(trackAccess.userId, user.id)))
    .leftJoin(devices, eq(devices.trackId, tracks.id))
    .where(eq(tracks.id, trackId));
  const access: TrackAccess | null = !row ? null : row.track.ownerId === user.id ? "owner" : (row.access ?? null);
  if (!row || !access) throw notFound("Track");
  if (RANK[access] < RANK[need]) throw forbidden(`Requires ${need} access to this track`);
  return { track: row.track, access, deviceId: row.deviceId };
}

export interface NewTrack {
  name: string;
  sourceType: TrackSourceType;
  color?: string;
  icon?: string | null;
  originKey?: string | null;
  /** Processing preset; defaults by source type (an importer can name a better one). */
  preset?: string;
}

/** Insert a track. Takes a db or transaction so a device can create its track atomically. */
export async function insertTrack(db: DbOrTx, ownerId: string, input: NewTrack): Promise<TrackRow> {
  let color = input.color;
  if (!color) {
    const used = await db.select({ color: tracks.color }).from(tracks).where(eq(tracks.ownerId, ownerId));
    color = pickTrackColor(used.map((u) => u.color));
  }
  const [row] = await db
    .insert(tracks)
    .values({
      id: newId(),
      ownerId,
      name: input.name,
      sourceType: input.sourceType,
      originKey: input.originKey ?? null,
      color,
      icon: input.icon ?? null,
      processing: defaultProcessing(isPresetId(input.preset) ? input.preset : presetForSource(input.sourceType)),
    })
    .returning();
  return row!;
}

/** A device and its track share one name: renaming either renames both. */
export async function renameDeviceAndTrack(db: DbOrTx, trackId: string, name: string): Promise<void> {
  await db.update(tracks).set({ name, updatedAt: new Date() }).where(eq(tracks.id, trackId));
  await db.update(devices).set({ name }).where(eq(devices.trackId, trackId));
}
