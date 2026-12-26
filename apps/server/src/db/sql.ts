// SQL fragments and helpers every module uses. Times cross the API as integer epoch ms and live in the
// database as timestamptz (docs/adr/0005-ids-and-time.md); these convert at the SQL boundary.
import type { Request } from "express";
import type { PoolClient } from "pg";
import type { AppContext } from "../context";
import { queryInt } from "../lib/body";

/** The timestamptz an epoch-ms parameter or column means (built from the integer: no float rounding). */
export const atMs = (p: string) => `(timestamptz 'epoch' + ${p}::bigint * interval '1 millisecond')`;

/** A timestamptz as integer epoch ms (a float8 the `pg` driver returns as a number). */
export const msOf = (col: string) => `round(extract(epoch FROM ${col}) * 1000)::float8`;

/** Every write to a synced row: a new edit time and sync cursor, so phones pull the change. */
export const TOUCH = "updated_at = now(), seq = nextval('sync_seq')";

/** `%term%` for ILIKE, with the user's own % and _ taken literally. */
export const like = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** Run `fn` in one transaction on its own connection: committed if it returns, rolled back if it throws. */
export async function inTx<T>(ctx: AppContext, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await ctx.pool.connect();
  try {
    await c.query("BEGIN");
    const out = await fn(c);
    await c.query("COMMIT");
    return out;
  } catch (err) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
}

/** `?limit=` (clamped to 1…max, `def` when absent) and `?offset=` (≥ 0) of a list request. */
export function pageOf(req: Request, def: number, max: number): { limit: number; offset: number } {
  return {
    limit: Math.min(Math.max(queryInt(req, "limit") ?? def, 1), max),
    offset: Math.max(queryInt(req, "offset") ?? 0, 0),
  };
}
