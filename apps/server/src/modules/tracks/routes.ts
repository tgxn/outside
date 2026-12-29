import { TRACK_SOURCE_TYPES, type TrackAccessEntry } from "@outside/shared";
import { and, asc, eq } from "drizzle-orm";
import { Router } from "express";
import type { AppContext } from "../../context";
import { trackAccess, tracks, users } from "../../db/schema";
import { requireSession, requireUploader, requireUser, userOf } from "../../http/auth";
import {
  bodyOf,
  COLOR_RE,
  idParam,
  optBool,
  optEnum,
  optNullableStr,
  optStr,
  optUuidField,
  queryStr,
  shareFieldsIn,
  str,
  uuidField,
} from "../../lib/body";
import { badRequest, forbidden, notFound } from "../../lib/errors";
import { trackContents } from "./contents";
import { sendTrackExport } from "./export";
import { insertTrack, listTracksForUser, renameDeviceAndTrack, requireTrackAccess, toTrackDto } from "./service";
import { visibleContents } from "./visibility";

export function trackRoutes(ctx: AppContext): Router {
  const r = Router();

  r.get("/tracks", requireUser, async (req, res) => {
    res.json({ items: await listTracksForUser(ctx, userOf(req).id) });
  });

  r.get("/tracks/:id", requireUser, async (req, res) => {
    const { track, access, deviceId } = await requireTrackAccess(ctx, userOf(req), idParam(req, "id", "Track"), "read");
    res.json(toTrackDto(track, access, deviceId));
  });

  r.get("/tracks/:id/contents", requireUser, async (req, res) => {
    const user = userOf(req);
    const { track, visible } = await requireTrackAccess(ctx, user, idParam(req, "id", "Track"), "read");
    res.json(visibleContents(visible, await trackContents(ctx, track, user.timezone)));
  });

  // The whole track as one JSON file, to import on another server (docs/adr/0020). Owner only:
  // sharing a track lets people view it, not take a copy of all of it.
  r.get("/tracks/:id/export", requireSession, async (req, res) => {
    const { track } = await requireTrackAccess(ctx, userOf(req), idParam(req, "id", "Track"), "owner");
    await sendTrackExport(ctx, track, req, res);
  });

  // Manual tracks (no device). Device tracks are created by POST /devices; import tracks by imports.
  r.post("/tracks", requireSession, requireUploader, async (req, res) => {
    const user = userOf(req);
    const b = bodyOf(req);
    let ownerId = user.id;
    const requestedOwner = optUuidField(b, "ownerId");
    if (requestedOwner && requestedOwner !== user.id) {
      if (user.role !== "admin") throw forbidden("Only admins can create tracks for other users");
      const [owner] = await ctx.db.select({ id: users.id }).from(users).where(eq(users.id, requestedOwner));
      if (!owner) throw notFound("User");
      ownerId = requestedOwner;
    }
    const track = await insertTrack(ctx.db, ownerId, {
      name: str(b, "name", { min: 1, max: 100 }),
      sourceType: optEnum(b, "sourceType", TRACK_SOURCE_TYPES) ?? "manual",
      color: optStr(b, "color", { pattern: COLOR_RE }),
      icon: optNullableStr(b, "icon", { max: 64 }),
    });
    res.status(201).json(toTrackDto(track, ownerId === user.id ? "owner" : "read", null));
  });

  r.patch("/tracks/:id", requireSession, async (req, res) => {
    const id = idParam(req, "id", "Track");
    const { access, deviceId } = await requireTrackAccess(ctx, userOf(req), id, "owner");
    const b = bodyOf(req);
    const name = optStr(b, "name", { min: 1, max: 100 });
    const row = await ctx.db.transaction(async (tx) => {
      if (name !== undefined) await renameDeviceAndTrack(tx, id, name); // device + track share a name
      const [updated] = await tx
        .update(tracks)
        .set({
          color: optStr(b, "color", { pattern: COLOR_RE }),
          icon: optNullableStr(b, "icon", { max: 64 }),
          haPublish: optBool(b, "haPublish"),
          updatedAt: new Date(),
        })
        .where(eq(tracks.id, id))
        .returning();
      return updated!;
    });
    res.json(toTrackDto(row, access, deviceId));
  });

  // Deleting a track deletes its raw points, and its device if it has one (FK cascade).
  // Explicit and confirmed by name (docs/adr/0006).
  r.delete("/tracks/:id", requireSession, async (req, res) => {
    const id = idParam(req, "id", "Track");
    const { track } = await requireTrackAccess(ctx, userOf(req), id, "owner");
    if (queryStr(req, "confirm") !== track.name) {
      throw badRequest("Confirm deletion by passing ?confirm=<track name>");
    }
    await ctx.db.delete(tracks).where(eq(tracks.id, id));
    res.status(204).end();
  });

  r.get("/tracks/:id/access", requireSession, async (req, res) => {
    const id = idParam(req, "id", "Track");
    await requireTrackAccess(ctx, userOf(req), id, "owner");
    const rows = await ctx.db
      .select({ userId: trackAccess.userId, username: users.username, fields: trackAccess.fields })
      .from(trackAccess)
      .innerJoin(users, eq(users.id, trackAccess.userId))
      .where(eq(trackAccess.trackId, id))
      .orderBy(asc(users.username));
    const items: TrackAccessEntry[] = rows;
    res.json({ items });
  });

  // Share with someone, or change what their share shows (docs/adr/0023-read-only-shares.md). `fields`
  // must be given: null follows the owner's default.
  r.put("/tracks/:id/access", requireSession, async (req, res) => {
    const id = idParam(req, "id", "Track");
    const { track } = await requireTrackAccess(ctx, userOf(req), id, "owner");
    const b = bodyOf(req);
    const userId = uuidField(b, "userId");
    if (userId === track.ownerId) throw badRequest("The owner always has access");
    const fields = b.fields === null ? null : shareFieldsIn(b, "fields");
    const [target] = await ctx.db.select({ id: users.id }).from(users).where(eq(users.id, userId));
    if (!target) throw notFound("User");
    await ctx.db
      .insert(trackAccess)
      .values({ trackId: id, userId, fields })
      .onConflictDoUpdate({ target: [trackAccess.trackId, trackAccess.userId], set: { fields } });
    await ctx.live.publishAccess([userId]);
    res.status(204).end();
  });

  r.delete("/tracks/:id/access/:userId", requireSession, async (req, res) => {
    const id = idParam(req, "id", "Track");
    const userId = idParam(req, "userId", "Share");
    await requireTrackAccess(ctx, userOf(req), id, "owner");
    await ctx.db.delete(trackAccess).where(and(eq(trackAccess.trackId, id), eq(trackAccess.userId, userId)));
    await ctx.live.publishAccess([userId]);
    res.status(204).end();
  });

  return r;
}
