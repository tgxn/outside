import { v7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestEnv, type TestEnv } from "./helpers";

let env: TestEnv;
beforeAll(async () => {
  env = await setupTestEnv();
});
afterAll(async () => {
  await env?.close();
});

/** The Postgres error code a statement fails with (CHECK constraints run before foreign keys). */
const failsWith = (sql: string, params: unknown[]) =>
  env.ctx.pool.query(sql, params).then(
    () => null,
    (err: { code?: string }) => err.code,
  );

describe("schema", () => {
  it("only accepts the values the code knows for enum-like columns", async () => {
    const CHECK = "23514";
    expect(
      await failsWith(
        `INSERT INTO segments (id, track_id, source, kind, start_ts, end_ts) VALUES ($1, $2, 'google', 'stay', now(), now())`,
        [v7(), v7()],
      ),
    ).toBe(CHECK);
    expect(
      await failsWith(
        `INSERT INTO segments (id, track_id, source, kind, start_ts, end_ts) VALUES ($1, $2, 'import', 'visit', now(), now())`,
        [v7(), v7()],
      ),
    ).toBe(CHECK);
    expect(
      await failsWith(`INSERT INTO imports (id, owner_id, files, status) VALUES ($1, $2, '[]', 'paused')`, [
        v7(),
        v7(),
      ]),
    ).toBe(CHECK);
    expect(
      await failsWith(
        `INSERT INTO processed_points (version_id, ts, geom, state) VALUES ($1, now(), ST_MakePoint(0, 0), 'idle')`,
        [v7()],
      ),
    ).toBe(CHECK);
  });
});
