// Processing config, versions and overrides (docs/06-api.md#tracks, docs/09-processing.md).
import { isPresetId, resolveConfig, toStored } from "@outside/pipeline";
import type { ProcessingConfig, TrackOverride, TrackProcessing, TrackVersion } from "@outside/shared";
import { Router } from "express";
import type { AppContext } from "../../context";
import { requireSession, requireUser, userOf } from "../../http/auth";
import { bodyOf, idParam, optNullableStr, optEnum } from "../../lib/body";
import { badRequest, notFound } from "../../lib/errors";
import { newId } from "../../lib/ids";
import { requireTrackAccess } from "../tracks/service";
import { activateVersion, markDirty, requestFullRun } from "./service";

const MS = (col: string) => `(extract(epoch FROM ${col}) * 1000)::float8`;
const TS = (p: string) => `timestamptz 'epoch' + ${p}::bigint * interval '1 millisecond'`;

const VERSION_COLS = `v.id, v.track_id AS "trackId", v.status, (v.id = t.active_version_id) AS active,
  v.pipeline_version AS "pipelineVersion", v.processing_rev AS "processingRev", v.config,
  ${MS("v.range_from")} AS "rangeFrom", ${MS("v.range_to")} AS "rangeTo", v.stats,
  ${MS("v.created_at")} AS "createdAt", ${MS("v.finished_at")} AS "finishedAt"`;

const OVERRIDE_COLS = `id, track_id AS "trackId", ${MS("from_ts")} AS "fromTs", ${MS("to_ts")} AS "toTs", action, note,
  ${MS("created_at")} AS "createdAt"`;

const roundTimes = <T extends object>(row: T, keys: (keyof T)[]): T => {
  for (const k of keys) if (typeof row[k] === "number") (row[k] as number) = Math.round(row[k] as number);
  return row;
};

/** A body that looks like a ProcessingConfig, normalised to the stored (minimal) form. */
function parseConfig(body: Record<string, unknown>): ProcessingConfig {
  if (!isPresetId(body.preset)) throw badRequest("preset must be a known preset");
  if (body.stages !== undefined && !Array.isArray(body.stages)) throw badRequest("stages must be an array");
  const stages = ((body.stages as unknown[] | undefined) ?? []).map((s, i) => {
    if (!s || typeof s !== "object") throw badRequest(`stages[${i}] must be an object`);
    const o = s as Record<string, unknown>;
    if (typeof o.id !== "string") throw badRequest(`stages[${i}].id must be a string`);
    return {
      id: o.id,
      enabled: typeof o.enabled === "boolean" ? o.enabled : true,
      params: o.params && typeof o.params === "object" ? (o.params as Record<string, unknown>) : {},
    };
  });
  return toStored(resolveConfig({ preset: body.preset, stages }));
}

export function processingRoutes(ctx: AppContext): Router {
  const r = Router();

  const processingOf = async (trackId: string): Promise<TrackProcessing> => {
    const { rows } = await ctx.pool.query<TrackProcessing>(
      `SELECT processing AS config, processing_rev AS "processingRev", active_version_id AS "activeVersionId"
         FROM tracks WHERE id = $1`,
      [trackId],
    );
    return rows[0]!;
  };

  r.get("/tracks/:id/processing", requireUser, async (req, res) => {
    const id = idParam(req, "id", "Track");
    await requireTrackAccess(ctx, userOf(req), id, "read");
    res.json(await processingOf(id));
  });

  // Saving bumps processing_rev and queues a full re-run (a run in progress restarts).
  r.put("/tracks/:id/processing", requireSession, async (req, res) => {
    const id = idParam(req, "id", "Track");
    await requireTrackAccess(ctx, userOf(req), id, "write");
    const config = parseConfig(bodyOf(req));
    await ctx.pool.query(
      "UPDATE tracks SET processing = $2, processing_rev = processing_rev + 1, updated_at = now() WHERE id = $1",
      [id, JSON.stringify(config)],
    );
    await requestFullRun(ctx, id);
    res.json(await processingOf(id));
  });

  r.post("/tracks/:id/process", requireSession, async (req, res) => {
    const id = idParam(req, "id", "Track");
    await requireTrackAccess(ctx, userOf(req), id, "write");
    await requestFullRun(ctx, id);
    res.status(202).end();
  });

  const versionsOf = async (trackId: string, versionId?: string): Promise<TrackVersion[]> => {
    const { rows } = await ctx.pool.query<TrackVersion>(
      `SELECT ${VERSION_COLS} FROM track_versions v JOIN tracks t ON t.id = v.track_id
        WHERE v.track_id = $1 ${versionId ? "AND v.id = $2" : ""} ORDER BY v.created_at DESC`,
      versionId ? [trackId, versionId] : [trackId],
    );
    return rows.map((v) => roundTimes(v, ["rangeFrom", "rangeTo", "createdAt", "finishedAt"]));
  };

  r.get("/tracks/:id/versions", requireUser, async (req, res) => {
    const id = idParam(req, "id", "Track");
    await requireTrackAccess(ctx, userOf(req), id, "read");
    res.json({ items: await versionsOf(id) });
  });

  r.post("/tracks/:id/versions/:vid/activate", requireSession, async (req, res) => {
    const id = idParam(req, "id", "Track");
    const vid = idParam(req, "vid", "Version");
    await requireTrackAccess(ctx, userOf(req), id, "write");
    if (!(await activateVersion(ctx, id, vid))) throw notFound("Version");
    res.json((await versionsOf(id, vid))[0]);
  });

  r.get("/tracks/:id/overrides", requireUser, async (req, res) => {
    const id = idParam(req, "id", "Track");
    await requireTrackAccess(ctx, userOf(req), id, "read");
    const { rows } = await ctx.pool.query<TrackOverride>(
      `SELECT ${OVERRIDE_COLS} FROM track_overrides WHERE track_id = $1 ORDER BY from_ts`,
      [id],
    );
    res.json({ items: rows.map((o) => roundTimes(o, ["fromTs", "toTs", "createdAt"])) });
  });

  // Overrides re-process the active version from where they start (the worker's next tick).
  r.post("/tracks/:id/overrides", requireSession, async (req, res) => {
    const id = idParam(req, "id", "Track");
    const user = userOf(req);
    await requireTrackAccess(ctx, user, id, "write");
    const b = bodyOf(req);
    const fromTs = b.fromTs;
    const toTs = b.toTs;
    if (typeof fromTs !== "number" || typeof toTs !== "number" || !Number.isFinite(fromTs) || toTs < fromTs) {
      throw badRequest("fromTs and toTs must be epoch ms with toTs ≥ fromTs");
    }
    const action = optEnum(b, "action", ["exclude", "include"] as const);
    if (!action) throw badRequest("action is required");
    const { rows } = await ctx.pool.query<TrackOverride>(
      `INSERT INTO track_overrides (id, track_id, from_ts, to_ts, action, note, created_by)
       VALUES ($1, $2, ${TS("$3")}, ${TS("$4")}, $5, $6, $7)
       RETURNING ${OVERRIDE_COLS}`,
      [
        newId(),
        id,
        Math.round(fromTs),
        Math.round(toTs),
        action,
        optNullableStr(b, "note", { max: 500 }) ?? null,
        user.id,
      ],
    );
    await markDirty(ctx, id, Math.round(fromTs));
    res.status(201).json(roundTimes(rows[0]!, ["fromTs", "toTs", "createdAt"]));
  });

  r.delete("/tracks/:id/overrides/:oid", requireSession, async (req, res) => {
    const id = idParam(req, "id", "Track");
    const oid = idParam(req, "oid", "Override");
    await requireTrackAccess(ctx, userOf(req), id, "write");
    const { rows } = await ctx.pool.query<{ fromTs: number }>(
      `DELETE FROM track_overrides WHERE id = $1 AND track_id = $2 RETURNING ${MS("from_ts")} AS "fromTs"`,
      [oid, id],
    );
    if (!rows[0]) throw notFound("Override");
    await markDirty(ctx, id, Math.round(rows[0].fromTs));
    res.status(204).end();
  });

  return r;
}
