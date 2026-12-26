import {
  INGEST_MAX_HEALTH,
  INGEST_MAX_POINTS,
  INGEST_MAX_READINGS,
  type IngestDataResult,
  type IngestResult,
} from "@outside/shared";
import {
  type Check,
  checkHealthRecord,
  checkReading,
  ingestBatchShape,
  ingestHealthShape,
  ingestReadingsShape,
} from "@outside/shared/validators";
import { type Request, Router } from "express";
import type { AppContext } from "../../context";
import { upsertHealth } from "../../db/health";
import { insertReadings } from "../../db/readings";
import { canUpload, deviceOf, requireDevice } from "../../http/auth";
import { bodyOf } from "../../lib/body";
import { badRequest, forbidden, tooLarge } from "../../lib/errors";
import { ingestPoints } from "./service";

/** The batch's items, unchecked: each is checked on its own, so a bad one doesn't sink the rest. */
function batchOf<K extends string>(
  req: Request,
  key: K,
  max: number,
  shape: { safeParse(v: unknown): SafeParse<Record<K, unknown[]>> },
): unknown[] {
  const b = bodyOf(req);
  const list = b[key];
  if (Array.isArray(list) && list.length > max) throw tooLarge(`At most ${max} ${key} per batch`);
  const parsed = shape.safeParse(b);
  if (!parsed.success) {
    throw badRequest(
      "Invalid ingest batch",
      parsed.error.issues.map((i) => ({ path: i.path, message: i.message })),
    );
  }
  return parsed.data[key];
}

type SafeParse<T> =
  { success: true; data: T } | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } };

function checkAll<T>(items: unknown[], check: (raw: unknown, now: number) => Check<T>) {
  const now = Date.now();
  const valid: T[] = [];
  const rejected: IngestDataResult["rejected"] = [];
  items.forEach((raw, index) => {
    const c = check(raw, now);
    if (c.ok) valid.push(c.value);
    else rejected.push({ index, reason: c.reason });
  });
  return { valid, rejected };
}

export function ingestRoutes(ctx: AppContext): Router {
  const r = Router();

  // docs/06-api.md#ingest: device token, ≤1000 points, idempotent by (track_id, ts).
  // The token identifies the device, and the device owns exactly one track: that is where points go.
  r.post("/ingest/points", requireDevice, async (req, res) => {
    const device = deviceOf(req);
    const user = req.auth!.user;
    const points = batchOf(req, "points", INGEST_MAX_POINTS, ingestBatchShape);
    if (!canUpload(user)) throw forbidden("Upload permission required");

    const out = await ingestPoints(ctx, device.trackId, points);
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

  /** Phone readings with their own times (docs/06-api.md#ingest): idempotent by (track_id, ts). */
  r.post("/ingest/readings", requireDevice, async (req, res) => {
    const device = deviceOf(req);
    const items = batchOf(req, "readings", INGEST_MAX_READINGS, ingestReadingsShape);
    if (!canUpload(req.auth!.user)) throw forbidden("Upload permission required");
    const { valid, rejected } = checkAll(items, checkReading);
    const out = await insertReadings(ctx.pool, device.trackId, valid);
    const body: IngestDataResult = {
      accepted: out.inserted,
      updated: out.updated,
      duplicates: valid.length - out.inserted - out.updated,
      rejected,
      configRev: device.configRev,
    };
    res.json(body);
  });

  /**
   * Health Connect records: they belong to the device's user, not its track. Idempotent by record id;
   * a newer edit replaces the stored record.
   */
  r.post("/ingest/health", requireDevice, async (req, res) => {
    const device = deviceOf(req);
    const items = batchOf(req, "records", INGEST_MAX_HEALTH, ingestHealthShape);
    if (!canUpload(req.auth!.user)) throw forbidden("Upload permission required");
    const { valid, rejected } = checkAll(items, checkHealthRecord);
    const who = { userId: device.userId, source: "health-connect", deviceId: device.id } as const;
    const out = await upsertHealth(ctx.pool, who, valid);
    const body: IngestDataResult = {
      accepted: out.inserted,
      updated: out.updated,
      duplicates: valid.length - out.inserted - out.updated,
      rejected,
      configRev: device.configRev,
    };
    res.json(body);
  });

  return r;
}
