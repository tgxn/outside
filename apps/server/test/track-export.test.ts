import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  CLIENT_HEADER,
  type CreateDeviceResult,
  type ImportDto,
  type PairResult,
  type Track,
  type TrackExportFile,
  type TrackOverride,
  type TrackProcessing,
} from "@outside/shared";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startWorker } from "../src/worker";
import { setupTestEnv, type TestEnv, webAgent } from "./helpers";

const API = "/api/v1";
const T0 = Date.UTC(2026, 10, 30, 8, 0, 0);

let env: TestEnv;
let dataDir: string;
let worker: { stop: () => Promise<void> };
let alice: ReturnType<typeof webAgent>;
let bob: ReturnType<typeof webAgent>;
let carol: ReturnType<typeof webAgent>;
let device: CreateDeviceResult;
let exported: TrackExportFile;
let exportText: string;

type Agent = ReturnType<typeof webAgent>;

async function exportOf(agent: Agent, trackId: string): Promise<{ text: string; file: TrackExportFile }> {
  const res = await agent
    .get(`${API}/tracks/${trackId}/export`)
    .buffer(true)
    .parse((r, cb) => textParser(r as unknown as NodeJS.ReadableStream, cb));
  expect(res.status).toBe(200);
  const text = res.body as string;
  return { text, file: JSON.parse(text) as TrackExportFile };
}

// Keep the body as text, exactly as a browser would save it.
function textParser(res: NodeJS.ReadableStream, cb: (err: Error | null, body: string) => void): void {
  let s = "";
  res.setEncoding("utf8");
  res.on("data", (c: string) => (s += c));
  res.on("end", () => cb(null, s));
}

async function importFile(agent: Agent, text: string): Promise<ImportDto> {
  const res = await agent.agent
    .post(`${API}/imports`)
    .set(CLIENT_HEADER, "web")
    .attach("files", Buffer.from(text), "outside-track-phone.json");
  expect(res.status).toBe(201);
  return waitFor(agent, res.body.id as string, (i) => i.status === "ready");
}

async function waitFor(agent: Agent, id: string, ok: (i: ImportDto) => boolean): Promise<ImportDto> {
  for (let i = 0; i < 300; i++) {
    const imp = (await agent.get(`${API}/imports/${id}`)).body as ImportDto;
    if (ok(imp)) return imp;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`import ${id} never reached the expected state`);
}

async function run(agent: Agent, imp: ImportDto): Promise<ImportDto> {
  const res = await agent.post(`${API}/imports/${imp.id}/run`, {
    sections: [{ importerId: "outside-track", mapping: {}, options: {} }],
  });
  expect(res.status).toBe(200);
  return waitFor(agent, imp.id, (i) => i.status === "done" || i.status === "failed");
}

/** The data of an export, without what is about the server or the moment it was written. */
const dataOf = (f: TrackExportFile) => ({
  overrides: f.overrides,
  activities: f.activities,
  segments: f.segments,
  health: f.health,
  readings: f.readings,
  points: f.points,
});

beforeAll(async () => {
  dataDir = await mkdtemp(path.join(tmpdir(), "outside-export-"));
  env = await setupTestEnv({ DATA_DIR: dataDir });
  worker = await startWorker(env.ctx);
  alice = webAgent(env.app);
  await alice.post(`${API}/auth/setup`, { username: "alice", password: "correct horse" });
  await alice.post(`${API}/users`, { username: "bob", password: "bobs password" });
  await alice.post(`${API}/users`, { username: "carol", password: "carols password", canUpload: true });
  bob = webAgent(env.app);
  await bob.post(`${API}/auth/login`, { username: "bob", password: "bobs password" });
  carol = webAgent(env.app);
  await carol.post(`${API}/auth/login`, { username: "carol", password: "carols password" });

  // Alice's phone track, with everything a track can hold.
  device = (await alice.post(`${API}/devices`, { name: "Pixel" })).body as CreateDeviceResult;
  const paired = (
    await request(env.app).post(`${API}/devices/pair`).send({ code: device.pairing.code, platform: "android" })
  ).body as PairResult;
  const points = Array.from({ length: 12 }, (_, i) => ({
    ts: T0 + i * 60_000,
    lat: -33.8688 + i * 0.0003,
    lon: 151.2093 + i * 0.0003,
    acc: 5 + i,
    ...(i % 2 ? { alt: 20.5, vacc: 3, spd: 1.25, brg: 90, src: "gps" } : { src: "fused", net: "wifi" }),
    ...(i === 3 ? { batt: 77, chg: true, act: "walking", actConf: 80, metrics: { pressure: 1013.5 } } : {}),
    ...(i === 4 ? { extra: { source: "google:deviceTag:9", nested: { a: null } } } : {}),
  }));
  const ingest = await request(env.app)
    .post(`${API}/ingest/points`)
    .set("Authorization", `Bearer ${paired.token}`)
    .send({ points });
  expect(ingest.body.accepted).toBe(12);
  const trackId = device.track.id;
  await alice.put(`${API}/tracks/${trackId}/processing`, {
    preset: "phone-good",
    stages: [{ id: "accuracy", enabled: false, params: {} }],
  });
  await alice.post(`${API}/tracks/${trackId}/overrides`, {
    fromTs: T0 + 120_000,
    toTs: T0 + 180_000,
    action: "exclude",
    note: "tunnel",
  });
  await alice.patch(`${API}/tracks/${trackId}`, { color: "#ae3ec9" });
  // What imports leave on a track: an origin key, a visit at a place, a trip and a workout.
  const q = (sql: string, params: unknown[]) => env.ctx.pool.query(sql, params);
  const owner = device.track.ownerId;
  await q("INSERT INTO track_origins (owner_id, origin_key, track_id) VALUES ($1, 'google:deviceTag:9', $2)", [
    owner,
    trackId,
  ]);
  await q(
    `INSERT INTO places (id, owner_id, updated_at, name, geom, radius_m, source, external_ids, details, source_ts)
     VALUES ('01930000-0000-7000-8000-0000000000a1', $1, now(), 'Cafe', ST_SetSRID(ST_MakePoint(151.2093, -33.8688), 4326),
             75, 'google-visit', '{"googlePlaceId":"ChIJcafe"}', '{"semanticType":"TYPE_UNKNOWN"}', to_timestamp(1700000000))`,
    [owner],
  );
  await q(
    `INSERT INTO segments (id, track_id, source, kind, start_ts, end_ts, geom, place_id, stats) VALUES
       ('01930000-0000-7000-8000-0000000000b1', $1, 'import', 'stay', to_timestamp($2 / 1000.0), to_timestamp($3 / 1000.0),
        ST_SetSRID(ST_MakePoint(151.2093, -33.8688), 4326), '01930000-0000-7000-8000-0000000000a1', '{"visitConfidence":90}'),
       ('01930000-0000-7000-8000-0000000000b2', $1, 'import', 'move', to_timestamp($3 / 1000.0), to_timestamp($4 / 1000.0),
        ST_GeomFromText('LINESTRING(151.2093 -33.8688, 151.2123 -33.8658)', 4326), NULL, NULL)`,
    [trackId, T0, T0 + 300_000, T0 + 660_000],
  );
  await q(
    `INSERT INTO activities (id, track_id, external_id, name, sport, start_ts, end_ts, distance_m, duration_s, stats, source_file)
     VALUES ('01930000-0000-7000-8000-0000000000c1', $1, 'strava:42', 'Lunch walk', 'walk', to_timestamp($2 / 1000.0),
             to_timestamp($3 / 1000.0), 420.5, 660, '{"hrAvg":101}', '42.fit')`,
    [trackId, T0, T0 + 660_000],
  );
  await q(
    `INSERT INTO health_records (id, user_id, metric, source, origin, external_id, start_ts, end_ts, value, offsets_ms, "values")
     VALUES ('01930000-0000-7000-8000-0000000000d1', $1, 'hr', 'import', 'fit:garmin:1', 'strava:42',
             to_timestamp($2 / 1000.0), to_timestamp($3 / 1000.0), NULL, '{0,60000}', '{98,104}'),
            ('01930000-0000-7000-8000-0000000000d2', $1, 'steps', 'health-connect', 'watch', 'hc-1',
             to_timestamp($2 / 1000.0), to_timestamp($3 / 1000.0), 250, NULL, NULL)`,
    [owner, T0, T0 + 60_000],
  );
});

afterAll(async () => {
  await worker?.stop();
  await env?.close();
  await rm(dataDir, { recursive: true, force: true });
});

describe("track export", () => {
  it("downloads the whole track as one JSON file", async () => {
    ({ text: exportText, file: exported } = await exportOf(alice, device.track.id));
    expect(exported).toMatchObject({
      format: "outside-track",
      version: 1,
      track: {
        id: device.track.id,
        name: "Pixel",
        sourceType: "phone",
        color: "#ae3ec9",
        origins: ["google:deviceTag:9"],
        processing: { preset: "phone-good", stages: [{ id: "accuracy", enabled: false, params: {} }] },
        pointCount: 12,
      },
      overrides: [{ fromTs: T0 + 120_000, toTs: T0 + 180_000, action: "exclude", note: "tunnel" }],
      activities: [
        { externalId: "strava:42", name: "Lunch walk", sport: "walk", distanceM: 420.5, sourceFile: "42.fit" },
      ],
    });
    // Members in the order readers stream them.
    expect(Object.keys(exported)).toEqual([
      "format",
      "version",
      "exportedAt",
      "generator",
      "track",
      "overrides",
      "activities",
      "segments",
      "health",
      "readings",
      "points",
    ]);
    expect(exported.segments).toEqual([
      {
        source: "import",
        kind: "stay",
        startTs: T0,
        endTs: T0 + 300_000,
        geom: { type: "Point", coordinates: [151.2093, -33.8688] },
        mode: null,
        modeConfidence: null,
        distanceM: null,
        stats: { visitConfidence: 90 },
        place: {
          name: "Cafe",
          notes: null,
          lat: -33.8688,
          lon: 151.2093,
          radiusM: 75,
          source: "google-visit",
          externalIds: { googlePlaceId: "ChIJcafe" },
          details: { semanticType: "TYPE_UNKNOWN" },
          sourceTs: 1_700_000_000_000,
          style: null,
        },
      },
      expect.objectContaining({ kind: "move", place: null, geom: expect.objectContaining({ type: "LineString" }) }),
    ]);
    expect(exported.points).toHaveLength(12);
    expect(exported.points[0]).toEqual({ ts: T0, lat: -33.8688, lon: 151.2093, acc: 5, src: "fused" });
    expect(exported.points[3]).toEqual({
      ts: T0 + 180_000,
      lat: expect.closeTo(-33.8679, 9),
      lon: expect.closeTo(151.2102, 9),
      acc: 8,
      alt: 20.5,
      vacc: 3,
      spd: 1.25,
      brg: 90,
      src: "gps",
      act: "walking",
      actConf: 80,
    });
    expect(exported.readings).toHaveLength(7);
    expect(exported.readings![0]).toEqual({ ts: T0, data: { net: "wifi" } });
    expect(exported.readings).toContainEqual({ ts: T0 + 180_000, data: { batt: 77, chg: true, pressure: 1013.5 } });
    // Only what this track's workouts brought: not the owner's other health data.
    expect(exported.health).toEqual([
      {
        metric: "hr",
        externalId: "strava:42",
        origin: "fit:garmin:1",
        startTs: T0,
        endTs: T0 + 60_000,
        value: null,
        offsetsMs: [0, 60_000],
        values: [98, 104],
      },
    ]);
    expect(exported.points[4]!.extra).toEqual({ source: "google:deviceTag:9", nested: { a: null } });
  });

  it("is a named attachment, gzipped on the wire when the client accepts it", async () => {
    const res = await alice.get(`${API}/tracks/${device.track.id}/export`).set("Accept-Encoding", "gzip");
    expect(res.headers["content-disposition"]).toMatch(
      /^attachment; filename="?outside-track-pixel-\d{4}-\d{2}-\d{2}\.json"?$/,
    );
    expect(res.headers["content-encoding"]).toBe("gzip");
    const plain = await alice.get(`${API}/tracks/${device.track.id}/export`).set("Accept-Encoding", "identity");
    expect(plain.headers["content-encoding"]).toBeUndefined();
  });

  it("is for the owner only", async () => {
    expect((await bob.get(`${API}/tracks/${device.track.id}/export`)).status).toBe(404);
    await alice.put(`${API}/tracks/${device.track.id}/access`, {
      userId: (await bob.get(`${API}/auth/me`)).body.user.id,
      access: "read",
    });
    expect((await bob.get(`${API}/tracks/${device.track.id}/export`)).status).toBe(403);
  });
});

describe("importing an export", () => {
  let imp: ImportDto;
  let copy: Track;

  it("makes a new track with the same data and settings on another account", async () => {
    imp = await importFile(carol, exportText);
    expect(imp.sections.map((s) => s.importerId)).toEqual(["outside-track"]);
    const source = imp.sections[0]!.analysis!.sources[0]!;
    expect(source).toMatchObject({
      key: `outside:track:${device.track.id}`,
      label: "Pixel",
      suggestedSourceType: "phone",
      points: 12,
      segments: 2,
      activities: 1,
      existingTrackId: null,
    });
    const done = await run(carol, imp);
    expect(done.stats).toMatchObject({
      inserted: { points: 12, segments: 2, activities: 1, places: 1, readings: 7, health: 1 },
      rejected: 0,
    });
    copy = ((await carol.get(`${API}/tracks`)).body.items as Track[])[0]!;
    expect(copy).toMatchObject({
      name: "Pixel",
      sourceType: "phone",
      color: "#ae3ec9",
      pointCount: 12,
      deviceId: null,
    });
    const processing = (await carol.get(`${API}/tracks/${copy.id}/processing`)).body as TrackProcessing;
    expect(processing.config).toEqual(exported.track.processing);
    const overrides = (await carol.get(`${API}/tracks/${copy.id}/overrides`)).body.items as TrackOverride[];
    expect(overrides.map((o) => [o.fromTs, o.toTs, o.action, o.note])).toEqual([
      [T0 + 120_000, T0 + 180_000, "exclude", "tunnel"],
    ]);
  });

  it("round-trips: exporting the copy gives back the same data", async () => {
    const { file } = await exportOf(carol, copy.id);
    expect(dataOf(file)).toEqual(dataOf(exported));
    expect(file.track).toMatchObject({
      name: exported.track.name,
      sourceType: exported.track.sourceType,
      color: exported.track.color,
      processing: exported.track.processing,
      pointCount: 12,
      firstTs: exported.track.firstTs,
      lastTs: exported.track.lastTs,
    });
    // The copy answers to the original's sources too, so a later import of them finds it.
    expect(file.track.origins.sort()).toEqual(["google:deviceTag:9", `outside:track:${device.track.id}`]);
  });

  it("importing the same file again finds the copy and adds nothing", async () => {
    const again = await importFile(carol, exportText);
    expect(again.duplicateOf).toEqual([imp.id]);
    expect(again.sections[0]!.analysis!.sources[0]!.existingTrackId).toBe(copy.id);
    const done = await run(carol, again);
    expect(done.stats).toMatchObject({
      inserted: {},
      duplicates: { points: 12, segments: 2, activities: 1, places: 1, readings: 7, health: 1 },
      createdTrackIds: [],
    });
    const overrides = (await carol.get(`${API}/tracks/${copy.id}/overrides`)).body.items as TrackOverride[];
    expect(overrides).toHaveLength(1);
  });

  it("on the server that exported it, finds the original track", async () => {
    const back = await importFile(alice, exportText);
    expect(back.sections[0]!.analysis!.sources[0]!.existingTrackId).toBe(device.track.id);
    const done = await run(alice, back);
    expect(done.stats).toMatchObject({ inserted: {}, duplicates: { points: 12 }, createdTrackIds: [] });
    expect((await alice.get(`${API}/tracks`)).body.items).toHaveLength(1);
  });

  it("two exports of one track in one upload make one track, with each override once", async () => {
    await alice.post(`${API}/users`, { username: "dave", password: "daves password", canUpload: true });
    const dave = webAgent(env.app);
    await dave.post(`${API}/auth/login`, { username: "dave", password: "daves password" });
    const res = await dave.agent
      .post(`${API}/imports`)
      .set(CLIENT_HEADER, "web")
      .attach("files", Buffer.from(exportText), "monday.json")
      .attach("files", Buffer.from(exportText), "tuesday.json");
    const ready = await waitFor(dave, res.body.id as string, (i) => i.status === "ready");
    expect(ready.sections[0]!.analysis!.sources).toHaveLength(1);
    const done = await run(dave, ready);
    expect(done.stats).toMatchObject({ inserted: { points: 12 }, duplicates: { points: 12 } });
    const tracks = (await dave.get(`${API}/tracks`)).body.items as Track[];
    expect(tracks).toHaveLength(1);
    const overrides = (await dave.get(`${API}/tracks/${tracks[0]!.id}/overrides`)).body.items as TrackOverride[];
    expect(overrides).toHaveLength(1);
  });

  it("undo removes the copy with its settings", async () => {
    expect((await carol.del(`${API}/imports/${imp.id}/data`)).status).toBe(202);
    await waitFor(carol, imp.id, (i) => i.status === "undone");
    expect((await carol.get(`${API}/tracks`)).body.items).toHaveLength(0);
    const left = await env.ctx.pool.query("SELECT 1 FROM track_overrides WHERE track_id = $1", [copy.id]);
    expect(left.rowCount).toBe(0);
    // Carol's health data came from the import too; Alice's stays.
    const health = await env.ctx.pool.query("SELECT user_id FROM health_records WHERE source = 'import'");
    expect(health.rows).toEqual([{ user_id: device.track.ownerId }, { user_id: expect.any(String) }]);
  });
});
