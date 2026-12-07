import { Router } from "express";
import type { AppContext } from "../../context";
import { requireUser, userOf } from "../../http/auth";
import { queryStr } from "../../lib/body";
import { readableTrackIds } from "../tracks/service";

export function liveRoutes(ctx: AppContext): Router {
  const r = Router();

  async function visibleTracks(userId: string, requested?: string): Promise<string[]> {
    const readable = await readableTrackIds(ctx, userId);
    if (!requested) return readable;
    const want = new Set(requested.split(","));
    return readable.filter((id) => want.has(id));
  }

  r.get("/live", requireUser, async (req, res) => {
    const ids = await visibleTracks(userOf(req).id, queryStr(req, "tracks"));
    res.json({ items: await ctx.live.current(ids) });
  });

  // Server-Sent Events: position / version / import (docs/06-api.md#live-sse).
  r.get("/live/stream", requireUser, async (req, res) => {
    const ids = await visibleTracks(userOf(req).id, queryStr(req, "tracks"));
    ctx.live.attach(res, new Set(ids), userOf(req).id);
  });

  return r;
}
