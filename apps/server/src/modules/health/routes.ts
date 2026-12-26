// Your health data (docs/06-api.md#health-data). Always the signed-in user's own: no track, share or
// admin role gives access to anyone else's. It's /health-data because /health is the uptime check.
import {
  HEALTH_MAX_SPAN_MS,
  HEALTH_METRICS,
  type HealthMetric,
  type HealthRecord,
  type HealthSummaryRow,
  isHealthMetric,
  type ListResponse,
} from "@outside/shared";
import { Router } from "express";
import type { AppContext } from "../../context";
import { atMs, msOf } from "../../db/sql";
import { requireSession, requireUser, userOf } from "../../http/auth";
import { queryInt, queryStr } from "../../lib/body";
import { badRequest } from "../../lib/errors";

function metricsParam(raw: string | undefined): HealthMetric[] {
  if (raw === undefined) return [...HEALTH_METRICS];
  const list = raw.split(",");
  if (!list.every(isHealthMetric)) throw badRequest(`metrics must be among: ${HEALTH_METRICS.join(", ")}`);
  return list as HealthMetric[];
}

export function healthRoutes(ctx: AppContext): Router {
  const r = Router();

  /** Records that overlap a range, whole. */
  r.get("/health-data", requireUser, async (req, res) => {
    const metrics = metricsParam(queryStr(req, "metrics"));
    const from = queryInt(req, "from", true);
    const to = queryInt(req, "to", true);
    if (to <= from || to - from > HEALTH_MAX_SPAN_MS) throw badRequest("Range must be positive and at most 31 days");
    const { rows } = await ctx.pool.query<HealthRecord>(
      `SELECT id, metric, source, origin, external_id AS "externalId", ${msOf("start_ts")} AS "startTs",
              ${msOf("end_ts")} AS "endTs", value, offsets_ms AS "offsetsMs", "values"
         FROM health_records
        WHERE user_id = $1 AND metric = ANY($2::text[]) AND start_ts < ${atMs("$4")} AND end_ts >= ${atMs("$3")}
        ORDER BY start_ts, id`,
      [userOf(req).id, metrics, from, to],
    );
    const body: ListResponse<HealthRecord> = { items: rows };
    res.json(body);
  });

  r.get("/health-data/summary", requireUser, async (req, res) => {
    const { rows } = await ctx.pool.query<HealthSummaryRow>(
      `SELECT metric, source, origin, count(*)::int AS records,
              sum(COALESCE(cardinality("values"), 1))::int AS "values",
              ${msOf("min(start_ts)")} AS "firstTs", ${msOf("max(end_ts)")} AS "lastTs"
         FROM health_records WHERE user_id = $1
        GROUP BY metric, source, origin ORDER BY metric, source, origin`,
      [userOf(req).id],
    );
    const body: ListResponse<HealthSummaryRow> = { items: rows };
    res.json(body);
  });

  // One row of the summary: a metric from one source and origin. Without `origin`, only the records that
  // name none, so leaving it out can't delete more than was meant.
  r.delete("/health-data", requireSession, async (req, res) => {
    const metric = queryStr(req, "metric");
    const source = queryStr(req, "source");
    if (!metric || !isHealthMetric(metric)) throw badRequest("metric is required");
    if (source !== "health-connect" && source !== "import") throw badRequest("source must be health-connect or import");
    if (queryStr(req, "confirm") !== "1") throw badRequest("Confirm deletion by passing ?confirm=1");
    const { rowCount } = await ctx.pool.query(
      `DELETE FROM health_records
        WHERE user_id = $1 AND metric = $2 AND source = $3 AND origin IS NOT DISTINCT FROM $4::text`,
      [userOf(req).id, metric, source, queryStr(req, "origin") ?? null],
    );
    res.json({ deleted: rowCount ?? 0 });
  });

  return r;
}
