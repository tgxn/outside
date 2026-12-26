// The move of battery and sensor values out of `points` (migration 0003), and shares becoming read-only
// (0005), on a database of its own that
// starts at the schema before it.
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getImporter } from "@outside/importers";
import { eq } from "drizzle-orm";
import pg from "pg";
import { v7, version } from "uuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config";
import { type AppContext, closeContext, createContext } from "../src/context";
import { DEFAULT_MIGRATIONS_DIR, runMigrations } from "../src/db/client";
import { users } from "../src/db/schema";
import { createLogger } from "../src/lib/logger";
import { RunState, ServerSink } from "../src/modules/imports/sink";
import { TEST_DATABASE_URL, TEST_REDIS_URL } from "./helpers";

const FIXTURE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../packages/importers/test/fixtures/tcx/ride.tcx",
);
const DB_NAME = `${new URL(TEST_DATABASE_URL).pathname.slice(1)}_migration`;
const T0 = Date.parse("2024-06-01T00:00:00Z"); // the fixture's ride
const LATER = Date.UTC(2024, 5, 2, 23, 59, 30);

let ctx: AppContext;
let oldDir: string;
const owner = v7();
const track = v7();
const imp = v7();
const friend = v7();

async function onServer(sql: string): Promise<void> {
  const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
  await client.connect();
  await client.query(sql).finally(() => client.end());
}

beforeAll(async () => {
  await onServer(`DROP DATABASE IF EXISTS "${DB_NAME}"`);
  await onServer(`CREATE DATABASE "${DB_NAME}"`);
  const url = new URL(TEST_DATABASE_URL);
  url.pathname = `/${DB_NAME}`;
  const config = loadConfig({
    NODE_ENV: "test",
    DATABASE_URL: url.href,
    REDIS_URL: TEST_REDIS_URL,
    PUBLIC_URL: "http://localhost:5173",
    APP_SECRET: "test-secret-0123456789abcdef0123456789",
    LOG_LEVEL: "silent",
  });
  ctx = await createContext(config, createLogger("silent"));

  oldDir = await mkdtemp(path.join(tmpdir(), "outside-migrations-"));
  await cp(DEFAULT_MIGRATIONS_DIR, oldDir, { recursive: true });
  const journal = path.join(oldDir, "meta/_journal.json");
  const all = JSON.parse(await readFile(journal, "utf8")) as { entries: { idx: number }[] };
  await writeFile(journal, JSON.stringify({ ...all, entries: all.entries.filter((e) => e.idx <= 1) }));
  await runMigrations(ctx.db, oldDir);

  const q = (sql: string, params: unknown[]) => ctx.pool.query(sql, params);
  await q("INSERT INTO users (id, username, password_hash, role) VALUES ($1, 'alice', 'x', 'admin')", [owner]);
  await q("INSERT INTO users (id, username, password_hash) VALUES ($1, 'bob', 'x')", [friend]);
  await q("INSERT INTO imports (id, owner_id, files, status) VALUES ($1, $2, '[]', 'done')", [imp, owner]);
  await q(
    `INSERT INTO tracks (id, owner_id, name, source_type, color, origin_key, processing)
     VALUES ($1, $2, 'Edge 530', 'import', '#2f9e44', 'tcx:edge-530:3333', '{"preset":"balanced","stages":[]}')`,
    [track, owner],
  );
  await q("INSERT INTO track_access (track_id, user_id, access) VALUES ($1, $2, 'write')", [track, friend]);
  await q("INSERT INTO track_origins (owner_id, origin_key, track_id) VALUES ($1, 'tcx:edge-530:3333', $2)", [
    owner,
    track,
  ]);
  await q(
    `INSERT INTO activities (id, track_id, import_id, external_id, sport, start_ts, end_ts)
     VALUES ($1, $2, $3, 'tcx:2024-06-01T00:00:00.000Z', 'ride', to_timestamp($4 / 1000.0), to_timestamp($5 / 1000.0))`,
    [v7(), track, imp, T0, T0 + 120_000],
  );
  const point = (ts: number, more: { batt?: number; chg?: boolean; net?: string; metrics?: object; imp?: string }) =>
    q(
      `INSERT INTO points (track_id, ts, geom, battery, charging, network, metrics, import_id)
       VALUES ($1, to_timestamp($2 / 1000.0), ST_SetSRID(ST_MakePoint(115.86, -31.95), 4326), $3, $4, $5, $6, $7)`,
      [track, ts, more.batt ?? null, more.chg ?? null, more.net ?? null, more.metrics ?? null, more.imp ?? null],
    );
  await point(T0, { metrics: { hr: 110, cad: 85, power: 180, dist: 0 }, imp });
  await point(T0 + 60_000, { metrics: { hr: 120, dist: 400 }, imp });
  await point(T0 + 600_000, { batt: 64, chg: false, net: "wifi" });
  await point(T0 + 700_000, {});
  await point(LATER, { metrics: { hr: 61 } });
  await point(LATER + 60_000, { metrics: { hr: 62 } });

  await runMigrations(ctx.db);
});

afterAll(async () => {
  if (ctx) await closeContext(ctx);
  await onServer(`DROP DATABASE IF EXISTS "${DB_NAME}" WITH (FORCE)`);
  if (oldDir) await rm(oldDir, { recursive: true, force: true });
});

describe("moving values out of points", () => {
  it("battery, network and device values become readings at the same times", async () => {
    const { rows } = await ctx.pool.query(
      `SELECT (extract(epoch FROM ts) * 1000)::float8 AS ts, data, import_id FROM device_readings ORDER BY ts`,
    );
    expect(rows).toEqual([
      { ts: T0, data: { dist: 0 }, import_id: imp },
      { ts: T0 + 60_000, data: { dist: 400 }, import_id: imp },
      { ts: T0 + 600_000, data: { batt: 64, chg: false, net: "wifi" }, import_id: null },
    ]);
    expect((await ctx.pool.query("SELECT 1 FROM points")).rowCount).toBe(6);
  });

  it("heart rate, cadence and power become one series per workout, or per UTC day outside any", async () => {
    const { rows } = await ctx.pool.query(
      `SELECT id, user_id, metric, source, origin, external_id, offsets_ms, "values", import_id
         FROM health_records ORDER BY start_ts, metric`,
    );
    const ride = "tcx:2024-06-01T00:00:00.000Z";
    expect(rows.map((r) => [r.metric, r.external_id, r.offsets_ms, r.values, r.import_id])).toEqual([
      ["cad", ride, [0], [85], imp],
      ["hr", ride, [0, 60_000], [110, 120], imp],
      ["power", ride, [0], [180], imp],
      ["hr", `track:${track}:2024-06-02`, [0], [61], null],
      ["hr", `track:${track}:2024-06-03`, [0], [62], null],
    ]);
    for (const r of rows) {
      expect(r).toMatchObject({ user_id: owner, source: "import", origin: "tcx:edge-530:3333" });
      expect(version(r.id as string)).toBe(7);
    }
  });

  it("importing the workout's file again finds them", async () => {
    const again = v7();
    await ctx.pool.query("INSERT INTO imports (id, owner_id, files, status) VALUES ($1, $2, '[]', 'running')", [
      again,
      owner,
    ]);
    const [user] = await ctx.db.select().from(users).where(eq(users.id, owner));
    const state = new RunState(ctx, again, user!, {});
    const tcx = getImporter("tcx")!;
    const sink = new ServerSink(
      state,
      { importerId: "tcx", mapping: {}, options: {} },
      new Map(),
      tcx.sourceType,
      tcx.preset,
    );
    await tcx.run([{ relPath: "ride.tcx", absPath: FIXTURE, size: 0 }], sink, {
      signal: new AbortController().signal,
      progress: () => undefined,
      log: { info: () => undefined, warn: () => undefined },
      options: {},
      filter: {},
    });
    expect(state.stats).toMatchObject({ duplicates: { points: 2, activities: 1, health: 3 } });
    expect(state.stats.inserted.health ?? 0).toBe(0);
    expect((await ctx.pool.query("SELECT 1 FROM health_records")).rowCount).toBe(5);
  });
});

describe("shares", () => {
  it("stay, read-only, and follow a default that shows nothing more", async () => {
    expect((await ctx.pool.query("SELECT * FROM track_access")).rows).toEqual([
      { track_id: track, user_id: friend, fields: null },
    ]);
    expect((await ctx.pool.query("SELECT DISTINCT share_fields FROM users")).rows).toEqual([{ share_fields: [] }]);
  });
});
