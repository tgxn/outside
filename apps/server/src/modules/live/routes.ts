import { Router } from "express";
import type { AppContext } from "../../context";
import { requireUser, userOf } from "../../http/auth";
import { queryStr } from "../../lib/body";
import { readableTracks } from "../tracks/service";
import { visibleLive, type Visibility } from "../tracks/visibility";

export function liveRoutes(ctx: AppContext): Router {
  const r = Router();

  async function visibleTracks(userId: string, requested?: string): Promise<Map<string, Visibility>> {
    const readable = await readableTracks(ctx, userId);
    if (!requested) return readable;
    const want = new Set(requested.split(","));
    return new Map([...readable].filter(([id]) => want.has(id)));
  }

  r.get("/live", requireUser, async (req, res) => {
    const tracks = await visibleTracks(userOf(req).id, queryStr(req, "tracks"));
    const items = await ctx.live.current([...tracks.keys()]);
    res.json({ items: items.map((p) => visibleLive(tracks.get(p.trackId)!, p)) });
  });

  // Server-Sent Events: position / version / import (docs/06-api.md#live-sse).
  r.get("/live/stream", requireUser, async (req, res) => {
    const userId = userOf(req).id;
    await ctx.live.attach(res, userId, () => visibleTracks(userId, queryStr(req, "tracks")));
  });

  return r;
}
