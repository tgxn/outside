import type { SyncChangeIn, SyncPullResult, SyncPushResult } from "@outside/shared";
import { SYNC_MAX_CHANGES, syncPushShape } from "@outside/shared/validators";
import { Router } from "express";
import type { AppContext } from "../../context";
import { requireUser, userOf } from "../../http/auth";
import { bodyOf, queryInt } from "../../lib/body";
import { badRequest, tooLarge } from "../../lib/errors";
import { pullChanges, pushChanges } from "./service";
import { pageOf } from "../../db/sql";

// Works with a web session or a device token (a device acts as its user).
export function syncRoutes(ctx: AppContext): Router {
  const r = Router();

  r.post("/sync", requireUser, async (req, res) => {
    const b = bodyOf(req);
    if (Array.isArray(b.changes) && b.changes.length > SYNC_MAX_CHANGES) {
      throw tooLarge(`At most ${SYNC_MAX_CHANGES} changes per push`);
    }
    const shape = syncPushShape.safeParse(b);
    if (!shape.success) {
      throw badRequest(
        "Invalid sync push",
        shape.error.issues.map((i) => ({ path: i.path, message: i.message })),
      );
    }
    const results = await pushChanges(ctx, userOf(req).id, shape.data.changes as SyncChangeIn[]);
    const body: SyncPushResult = { results };
    res.json(body);
  });

  r.get("/sync", requireUser, async (req, res) => {
    const since = queryInt(req, "since") ?? 0;
    const { limit } = pageOf(req, 500, 1000);
    const body: SyncPullResult = await pullChanges(ctx, userOf(req).id, since, limit);
    res.json(body);
  });

  return r;
}
