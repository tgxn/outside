import { defaultProcessing, isPresetId, presetForSource } from "@outside/pipeline";
import { pickTrackColor, type Track, type TrackAccess, type TrackSourceType } from "@outside/shared";
import { and, asc, eq, or } from "drizzle-orm";
import type { AppContext } from "../../context";
import type { DbOrTx } from "../../db/client";
import { devices, trackAccess, tracks, type TrackRow, type UserRow, users } from "../../db/schema";
import { forbidden, notFound } from "../../lib/errors";
import { newId } from "../../lib/ids";
import { shareVisibility, type Visibility } from "./visibility";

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

/** Tracks with what decides who sees them: the user's share, if any, and the owner's default. */
const accessQuery = (ctx: AppContext, userId: string) =>
  ctx.db
    .select({
      track: tracks,
      deviceId: devices.id,
      sharedWith: trackAccess.userId,
      fields: trackAccess.fields,
      defaults: users.shareFields,
    })
    .from(tracks)
    .innerJoin(users, eq(users.id, tracks.ownerId))
    .leftJoin(trackAccess, and(eq(trackAccess.trackId, tracks.id), eq(trackAccess.userId, userId)))
    .leftJoin(devices, eq(devices.trackId, tracks.id));

const readableBy = (userId: string) => or(eq(tracks.ownerId, userId), eq(trackAccess.userId, userId));

/** Tracks the user owns or that are shared with them, each with its owning device (if any). */
export async function listTracksForUser(ctx: AppContext, userId: string): Promise<Track[]> {
  const rows = await accessQuery(ctx, userId).where(readableBy(userId)).orderBy(asc(tracks.createdAt));
  return rows.map((r) => toTrackDto(r.track, r.track.ownerId === userId ? "owner" : "read", r.deviceId));
}

/** The tracks a user can read, and what they see of each. */
export async function readableTracks(ctx: AppContext, userId: string): Promise<Map<string, Visibility>> {
  const rows = await accessQuery(ctx, userId).where(readableBy(userId));
  return new Map(
    rows.map((r) => [r.track.id, r.track.ownerId === userId ? null : shareVisibility(r.fields, r.defaults)]),
  );
}

/**
 * Load a track and check the caller's access. No access at all → 404 (don't leak existence); a share
 * where the owner is needed → 403. Admins are NOT implicitly granted data access (docs/05). `visible`
 * says what they see of it: pass the track's data through ./visibility before sending it.
 */
export async function requireTrackAccess(
  ctx: AppContext,
  user: UserRow,
  trackId: string,
  need: TrackAccess,
): Promise<{ track: TrackRow; access: TrackAccess; deviceId: string | null; visible: Visibility }> {
  const [row] = await accessQuery(ctx, user.id).where(eq(tracks.id, trackId));
  const owner = row?.track.ownerId === user.id;
  if (!row || (!owner && row.sharedWith === null)) throw notFound("Track");
  if (need === "owner" && !owner) throw forbidden("Only the track's owner can do this");
  return {
    track: row.track,
    access: owner ? "owner" : "read",
    deviceId: row.deviceId,
    visible: owner ? null : shareVisibility(row.fields, row.defaults),
  };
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
