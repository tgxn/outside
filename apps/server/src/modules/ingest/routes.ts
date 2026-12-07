import { INGEST_MAX_POINTS, type IngestResult } from "@outside/shared";
import { ingestBatchShape } from "@outside/shared/validators";
import { Router } from "express";
import type { AppContext } from "../../context";
import { canUpload, deviceOf, requireDevice } from "../../http/auth";
import { bodyOf } from "../../lib/body";
import { badRequest, forbidden, tooLarge } from "../../lib/errors";
import { ingestPoints } from "./service";

export function ingestRoutes(ctx: AppContext): Router {
  const r = Router();

  // docs/06-api.md#ingest: device token, ≤1000 points, idempotent by (track_id, ts).
  // The token identifies the device, and the device owns exactly one track: that is where points go.
  r.post("/ingest/points", requireDevice, async (req, res) => {
    const device = deviceOf(req);
    const user = req.auth!.user;
    const b = bodyOf(req);
    if (Array.isArray(b.points) && b.points.length > INGEST_MAX_POINTS) {
      throw tooLarge(`At most ${INGEST_MAX_POINTS} points per batch`);
    }
    const shape = ingestBatchShape.safeParse(b);
    if (!shape.success) {
      throw badRequest(
        "Invalid ingest batch",
        shape.error.issues.map((i) => ({ path: i.path, message: i.message })),
      );
    }
    if (!canUpload(user)) throw forbidden("Upload permission required");

    const out = await ingestPoints(ctx, device.trackId, shape.data.points);
    req.log.debug(
      {
        trackId: device.trackId,
        accepted: out.accepted,
        duplicates: out.duplicates,
        rejected: out.rejected.length,
      },
      "ingest",
    );
    const body: IngestResult = {
      accepted: out.accepted,
      duplicates: out.duplicates,
      rejected: out.rejected,
      configRev: device.configRev,
    };
    res.json(body);
  });

  return r;
}
