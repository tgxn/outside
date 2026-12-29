// Migrations 0002 and 0003, on a database of its own that starts at the schema before them. 0002: battery and
// sensor values move out of `points`, and shares become read-only. 0003: unused columns and track types go,
// and a day's line keeps only its most detailed level.
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pg from "pg";
import { v7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config";
import { type AppContext, closeContext, createContext } from "../src/context";
import { DEFAULT_MIGRATIONS_DIR, runMigrations } from "../src/db/client";
import { createLogger } from "../src/lib/logger";
import { TEST_DATABASE_URL, TEST_REDIS_URL } from "./helpers";

const DB_NAME = `${new URL(TEST_DATABASE_URL).pathname.slice(1)}_migration`;
const T0 = Date.parse("2024-06-01T00:00:00Z");

let ctx: AppContext;
let oldDir: string;
const owner = v7();
const track = v7();
const imp = v7();
const friend = v7();
const car = v7();
const handmade = v7();
const version = v7();
const place = v7();
const note = v7();
const LINE = "MULTILINESTRINGM((115.86 -31.95 1717200000000, 115.87 -31.95 1717200060000))";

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
  const point = (ts: number, more: { batt?: number; chg?: boolean; net?: string; metrics?: object; imp?: string }) =>
    q(
      `INSERT INTO points (track_id, ts, geom, battery, charging, network, metrics, import_id)
       VALUES ($1, to_timestamp($2 / 1000.0), ST_SetSRID(ST_MakePoint(115.86, -31.95), 4326), $3, $4, $5, $6, $7)`,
      [track, ts, more.batt ?? null, more.chg ?? null, more.net ?? null, more.metrics ?? null, more.imp ?? null],
    );
  await point(T0, { metrics: { dist: 0 }, imp });
  await point(T0 + 60_000, { chg: true, imp });
  await point(T0 + 600_000, { batt: 64, chg: false, net: "wifi" });
  await point(T0 + 700_000, {});

  // What 0003 removes or changes: the ha, vehicle and manual types, a track's icon and HA switch, a note's
  // place, and the coarser day lines with moving time and modes.
  for (const [id, type] of [
    [car, "vehicle"],
    [handmade, "manual"],
  ])
    await q(
      `INSERT INTO tracks (id, owner_id, name, source_type, color, icon, ha_publish, processing)
       VALUES ($1, $2, $3, $3, '#e8590c', 'car', true, '{"preset":"vehicle","stages":[]}')`,
      [id, owner, type],
    );
  await q(
    `INSERT INTO places (id, owner_id, updated_at, name, geom) VALUES ($1, $2, now(), 'Cafe', ST_SetSRID(ST_MakePoint(115.86, -31.95), 4326))`,
    [place, owner],
  );
  await q(
    `INSERT INTO notes (id, owner_id, updated_at, ts, geom, title, place_id)
     VALUES ($1, $2, now(), now(), ST_SetSRID(ST_MakePoint(115.86, -31.95), 4326), 'Coffee', $3)`,
    [note, owner, place],
  );
  await q(
    `INSERT INTO track_versions (id, track_id, config, processing_rev, pipeline_version, status)
     VALUES ($1, $2, '{"preset":"balanced","stages":[]}', 1, '3', 'ready')`,
    [version, track],
  );
  await q(
    `INSERT INTO track_days (track_id, version_id, day, start_ts, end_ts, point_count, distance_m, moving_s,
                             line_hi, line_mid, line_lo, modes)
     VALUES ($1, $2, '2024-06-01', now(), now(), 2, 950, 60, ST_GeomFromText($3, 4326), ST_GeomFromText($3, 4326),
             ST_GeomFromText($3, 4326), '{"walk":{"m":950,"s":60}}')`,
    [track, version, LINE],
  );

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
      { ts: T0 + 60_000, data: { chg: true }, import_id: imp },
      { ts: T0 + 600_000, data: { batt: 64, chg: false, net: "wifi" }, import_id: null },
    ]);
    expect((await ctx.pool.query("SELECT 1 FROM points")).rowCount).toBe(4);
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

describe("0003: what isn't used goes", () => {
  it("drops the unused columns and keeps a day's most detailed line", async () => {
    const { rows } = await ctx.pool.query<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name IN ('tracks', 'notes', 'track_days')`,
    );
    const cols = rows.map((r) => `${r.table_name}.${r.column_name}`);
    for (const gone of [
      "tracks.icon",
      "tracks.ha_publish",
      "notes.place_id",
      "track_days.moving_s",
      "track_days.modes",
      "track_days.line_hi",
      "track_days.line_mid",
      "track_days.line_lo",
    ])
      expect(cols).not.toContain(gone);
    const day = await ctx.pool.query("SELECT ST_AsText(line) AS line, distance_m FROM track_days");
    expect(day.rows).toEqual([
      { line: "MULTILINESTRING M ((115.86 -31.95 1717200000000,115.87 -31.95 1717200060000))", distance_m: 950 },
    ]);
    expect((await ctx.pool.query("SELECT title FROM notes WHERE id = $1", [note])).rows).toEqual([{ title: "Coffee" }]);
  });

  it("makes tracks of the removed types imports", async () => {
    const { rows } = await ctx.pool.query("SELECT id, source_type FROM tracks ORDER BY id");
    expect(Object.fromEntries(rows.map((r) => [r.id, r.source_type]))).toEqual({
      [track]: "import",
      [car]: "import",
      [handmade]: "import",
    });
    await expect(ctx.pool.query("UPDATE tracks SET source_type = 'ha' WHERE id = $1", [car])).rejects.toThrow();
  });
});
