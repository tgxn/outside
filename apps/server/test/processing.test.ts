import { PIPELINE_VERSION } from "@outside/pipeline";
import type {
  CreateDeviceResult,
  LinesResponse,
  MeResponse,
  PairResult,
  PointsResponse,
  RawPointsResponse,
  SegmentOut,
  TrackProcessing,
  TrackVersion,
} from "@outside/shared";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { processDirty, runFull } from "../src/modules/processing/service";
import { keys } from "../src/redis";
import { setupTestEnv, type TestEnv, webAgent } from "./helpers";

const API = "/api/v1";
let env: TestEnv;
let alice: ReturnType<typeof webAgent>;
let phone: CreateDeviceResult;
let pair: PairResult;
let trackId: string;

// Perth (UTC+8), metres east/north of a point. 2024-03-01 23:30 UTC is already 2 March in Perth.
const LAT0 = -31.95;
const LON0 = 115.86;
const at = (x: number, y: number, ts: number) => ({
  ts,
  lat: LAT0 + y / 111_195,
  lon: LON0 + x / (111_195 * Math.cos((LAT0 * Math.PI) / 180)),
  acc: 10,
});
const T0 = Date.parse("2024-03-01T00:00:00Z");
const MIN = 60_000;

/** Home 30 min → walk 1.2 km east (with one spike) → café 30 min; next Perth morning home 20 min. */
function day(): { points: ReturnType<typeof at>[]; spikeTs: number } {
  const points: ReturnType<typeof at>[] = [];
  let t = T0;
  const jitter = (i: number) => ((i * 7919) % 30) - 15;
  for (let i = 0; i < 30; i++, t += MIN) points.push(at(jitter(i), jitter(i + 3), t));
  let spikeTs = 0;
  for (let i = 1; i <= 46; i++) {
    t += 20_000;
    points.push(at((1200 * i) / 46, 0, t));
    if (i === 20) {
      spikeTs = t + 10_000;
      points.push(at((1200 * i) / 46, 2000, spikeTs));
    }
  }
  for (let i = 0; i < 30; i++) {
    t += MIN;
    points.push(at(1200 + jitter(i), jitter(i + 5), t));
  }
  t = Date.parse("2024-03-01T23:30:00Z");
  for (let i = 0; i < 20; i++, t += MIN) points.push(at(jitter(i), jitter(i + 1), t));
  return { points, spikeTs };
}
const { points: DAY, spikeTs } = day();
const FROM = Date.parse("2024-02-29T16:00:00Z"); // 1 March 00:00 in Perth
const TO = Date.parse("2024-03-02T16:00:00Z");

const ingest = (points: object[]) =>
  request(env.app).post(`${API}/ingest/points`).set("Authorization", `Bearer ${pair.token}`).send({ points });

beforeAll(async () => {
  // Not the default (2), so the test shows the setting is read.
  env = await setupTestEnv({ KEEP_VERSIONS: "3" });
  alice = webAgent(env.app);
  await alice.post(`${API}/auth/setup`, { username: "alice", password: "correct horse", timezone: "Australia/Perth" });
  phone = (await alice.post(`${API}/devices`, { name: "Phone" })).body as CreateDeviceResult;
  trackId = phone.track.id;
  pair = (await request(env.app).post(`${API}/devices/pair`).send({ code: phone.pairing.code })).body as PairResult;
  expect((await ingest(DAY)).body.accepted).toBe(DAY.length);
  await processDirty(env.ctx); // the worker's tick: first time round, a full run
});
afterAll(async () => {
  await env?.close();
});

const activeVersion = async () =>
  (
    await env.ctx.pool.query<{ id: string; p: string; status: string }>(
      "SELECT v.id, v.pipeline_version AS p, v.status FROM tracks t JOIN track_versions v ON v.id = t.active_version_id WHERE t.id = $1",
      [trackId],
    )
  ).rows[0];

describe("processing", () => {
  it("processes a new track into an active version without touching raw points", async () => {
    expect(await activeVersion()).toMatchObject({ p: PIPELINE_VERSION, status: "ready" });
    const raw = await env.ctx.pool.query<{ n: number }>("SELECT count(*)::int AS n FROM points WHERE track_id = $1", [
      trackId,
    ]);
    expect(raw.rows[0]!.n).toBe(DAY.length);
    expect((await alice.get(`${API}/tracks/${trackId}/processing`)).body).toMatchObject({
      config: { preset: "phone-good", stages: [] },
      processingRev: 1,
    } satisfies Partial<TrackProcessing>);
  });

  it("serves processed points by default, raw on request, and flags in detail", async () => {
    const q = `track=${trackId}&from=${FROM}&to=${TO}`;
    const processed = (await alice.get(`${API}/points?${q}`)).body as PointsResponse;
    expect(processed.raw).toBe(false);
    expect(processed.points.some((p) => p.ts === spikeTs)).toBe(false);
    // The morning at home is one stay: every point sits on its centroid.
    const home = processed.points.filter((p) => p.ts < T0 + 30 * MIN);
    expect(home.every((p) => p.state === "stationary" && p.lat === home[0]!.lat && p.lon === home[0]!.lon)).toBe(true);

    const raw = (await alice.get(`${API}/points?${q}&raw=1`)).body as PointsResponse;
    expect(raw.raw).toBe(true);
    expect(raw.points).toHaveLength(DAY.length);

    const detail = (await alice.get(`${API}/points?${q}&raw=1&detail=1`)).body as RawPointsResponse;
    expect(detail.points[0]).toMatchObject({ act: null, receivedAt: expect.any(Number) });
    expect(detail.flags).toEqual([
      expect.objectContaining({
        ts: spikeTs,
        stage: "spike",
        flag: "spike",
        detail: expect.objectContaining({ dAB: expect.any(Number) }),
      }),
    ]);
  });

  it("serves stays and moves, day summaries and lines from the processed version", async () => {
    const segs = (await alice.get(`${API}/segments?track=${trackId}&from=${FROM}&to=${TO}&source=pipeline`)).body
      .items as SegmentOut[];
    expect(segs.map((s) => [s.kind, s.mode, s.source])).toEqual([
      ["stay", null, "pipeline"],
      ["move", "walk", "pipeline"],
      ["stay", null, "pipeline"],
      ["stay", null, "pipeline"],
    ]);
    expect(segs[1]!.distanceM).toBeGreaterThan(1100);
    expect(segs[1]!.distanceM).toBeLessThan(1400);
    expect(segs[0]!.geom?.type).toBe("Point");
    expect(segs[1]!.geom?.type).toBe("LineString");
    // Imported segments only by default.
    expect((await alice.get(`${API}/segments?track=${trackId}&from=${FROM}&to=${TO}`)).body.items).toEqual([]);

    const days = (await alice.get(`${API}/days?tracks=${trackId}`)).body.items as { day: string; count: number }[];
    expect(days.map((d) => d.day)).toEqual(["2024-03-01", "2024-03-02"]);
    expect(days[0]!.count).toBe(DAY.length - 20 - 1); // all but the next morning and the spike
    const { rows } = await env.ctx.pool.query<{ moving: number; modes: Record<string, { m: number }> }>(
      `SELECT moving_s AS moving, modes FROM track_days WHERE track_id = $1 AND day = '2024-03-01'`,
      [trackId],
    );
    expect(rows[0]!.moving).toBeGreaterThanOrEqual(700); // the walk, less its ends inside the stays
    expect(rows[0]!.modes.walk!.m).toBeGreaterThan(1100);

    const lines = (await alice.get(`${API}/lines?tracks=${trackId}&from=${FROM}&to=${TO}`)).body as LinesResponse;
    const d1 = lines.tracks[trackId]!.days[0]!;
    const maxNorth = Math.max(...d1.parts.flat().map((c) => c[1]));
    expect(maxNorth).toBeLessThan(LAT0 + 0.002); // the spike (2 km north) isn't drawn
  });

  it("saving a config bumps the revision; a full run makes a new active version", async () => {
    const before = (await activeVersion())!.id;
    const saved = (
      await alice.put(`${API}/tracks/${trackId}/processing`, {
        preset: "phone-good",
        stages: [
          { id: "spike", enabled: false, params: {} },
          { id: "stay", enabled: true, params: { radiusM: 75 } },
        ],
      })
    ).body as TrackProcessing;
    expect(saved).toMatchObject({
      processingRev: 2,
      config: { preset: "phone-good", stages: [{ id: "spike", enabled: false, params: {} }] },
    });
    expect((await alice.put(`${API}/tracks/${trackId}/processing`, { preset: "nope" })).status).toBe(400);

    const vid = await runFull(env.ctx, trackId);
    expect(vid).not.toBe(before);
    expect((await activeVersion())!.id).toBe(vid);
    // Without the spike filter the speed gate catches the same glitch.
    const flags = (await alice.get(`${API}/points?track=${trackId}&from=${FROM}&to=${TO}&raw=1&detail=1`)).body
      .flags as RawPointsResponse["flags"];
    expect(flags.map((f) => f.flag)).toEqual(["impossible_speed"]);

    const versions = (await alice.get(`${API}/tracks/${trackId}/versions`)).body.items as TrackVersion[];
    expect(versions.map((v) => [v.status, v.active, v.processingRev])).toEqual([
      ["ready", true, 2],
      ["superseded", false, 1],
    ]);

    // Roll back.
    const back = await alice.post(`${API}/tracks/${trackId}/versions/${before}/activate`);
    expect(back.body).toMatchObject({ id: before, active: true, status: "ready" });
    const old = (await alice.get(`${API}/points?track=${trackId}&from=${FROM}&to=${TO}&raw=1&detail=1`)).body
      .flags as RawPointsResponse["flags"];
    expect(old.map((f) => f.flag)).toEqual(["spike"]);
  });

  it("keeps the active version plus KEEP_VERSIONS others", async () => {
    for (let i = 0; i < 4; i++) await runFull(env.ctx, trackId);
    const versions = (await alice.get(`${API}/tracks/${trackId}/versions`)).body.items as TrackVersion[];
    expect(env.ctx.config.keepVersions).toBe(3);
    expect(versions).toHaveLength(1 + 3);
    expect(versions.filter((v) => v.active)).toHaveLength(1);
  });

  it("overrides exclude a range, incrementally; deleting one brings the points back", async () => {
    const created = await alice.post(`${API}/tracks/${trackId}/overrides`, {
      fromTs: T0,
      toTs: T0 + 9 * MIN,
      action: "exclude",
      note: "phone on the bench",
    });
    expect(created.status).toBe(201);
    await processDirty(env.ctx);
    const detail = async () =>
      (
        (await alice.get(`${API}/points?track=${trackId}&from=${FROM}&to=${TO}&raw=1&detail=1`))
          .body as RawPointsResponse
      ).flags;
    expect((await detail()).filter((f) => f.flag === "override_excluded")).toHaveLength(10);
    expect((await alice.get(`${API}/tracks/${trackId}/overrides`)).body.items).toEqual([
      expect.objectContaining({ fromTs: T0, toTs: T0 + 9 * MIN, action: "exclude", note: "phone on the bench" }),
    ]);

    expect((await alice.del(`${API}/tracks/${trackId}/overrides/${created.body.id}`)).status).toBe(204);
    await processDirty(env.ctx);
    expect((await detail()).filter((f) => f.flag === "override_excluded")).toHaveLength(0);
  });

  it("live uploads are processed incrementally into the active version", async () => {
    const vid = (await activeVersion())!.id;
    const t = Date.parse("2024-03-02T02:00:00Z");
    await ingest([at(0, 0, t), at(5, 5, t + MIN)]);
    await processDirty(env.ctx);
    expect((await activeVersion())!.id).toBe(vid);
    const { rows } = await env.ctx.pool.query<{ n: number }>(
      "SELECT point_count AS n FROM track_days WHERE track_id = $1 AND version_id = $2 AND day = '2024-03-02'",
      [trackId, vid],
    );
    expect(rows[0]!.n).toBe(22);
  });

  it("the live filter holds back a glitch", async () => {
    const t = Date.parse("2024-03-02T03:00:00Z");
    await ingest([at(0, 0, t)]);
    await ingest([at(30_000, 0, t + 10_000)]); // 30 km in 10 s
    const live = (await alice.get(`${API}/live?tracks=${trackId}`)).body.items;
    expect(live).toEqual([expect.objectContaining({ ts: t })]);
  });

  // Last: it moves alice out of Perth.
  it("changing the owner's timezone re-runs their tracks, so days split at the new midnight", async () => {
    const day1 = async () =>
      ((await alice.get(`${API}/days?tracks=${trackId}`)).body.items as { day: string; count: number }[]).find(
        (d) => d.day === "2024-03-01",
      )!.count;
    const perth = await day1();
    const requests = Number((await env.ctx.redis.get(keys.procFullReq(trackId))) ?? 0);
    const me = ((await alice.get(`${API}/auth/me`)).body as MeResponse).user;

    expect((await alice.patch(`${API}/users/${me.id}`, { timezone: "UTC" })).status).toBe(200);
    expect(Number(await env.ctx.redis.get(keys.procFullReq(trackId)))).toBe(requests + 1);
    // The same timezone again asks for nothing.
    await alice.patch(`${API}/users/${me.id}`, { timezone: "UTC" });
    expect(Number(await env.ctx.redis.get(keys.procFullReq(trackId)))).toBe(requests + 1);

    await runFull(env.ctx, trackId);
    // The next morning's 20 points (23:30 UTC, already 2 March in Perth) now fall on 1 March.
    expect(await day1()).toBe(perth + 20);
  });
});
