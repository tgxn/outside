// Read-only shares and what each one shows (docs/adr/0023-read-only-shares.md), on every endpoint that
// serves a track's data and on the live stream.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  CLIENT_HEADER,
  type CreateDeviceResult,
  type LivePosition,
  type MeResponse,
  type PairResult,
  type PointDetail,
  type PointsResponse,
  type RawPointsResponse,
  type ReadingsResponse,
  SESSION_COOKIE,
  type SegmentOut,
  type Track,
  type TrackAccessEntry,
  type TrackContents,
} from "@outside/shared";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { requestFullRun } from "../src/modules/processing/service";
import { startWorker } from "../src/worker";
import { setupTestEnv, type TestEnv, webAgent } from "./helpers";

const API = "/api/v1";
const MIN = 60_000;
const T0 = Math.floor(Date.now() / MIN) * MIN - 120 * MIN;

let env: TestEnv;
let worker: { stop: () => Promise<void> };
let server: Server;
let base: string;
let alice: ReturnType<typeof webAgent>;
let bob: ReturnType<typeof webAgent>;
let bobId: string;
let trackId: string;
let token: string;

const ingest = (what: "points" | "readings" | "health", body: object) =>
  request(env.app).post(`${API}/ingest/${what}`).set("Authorization", `Bearer ${token}`).send(body);

const setDefault = (shareFields: string[]) => alice.patch(`${API}/auth/me`, { shareFields });
const share = (fields: unknown) => alice.put(`${API}/tracks/${trackId}/access`, { userId: bobId, fields });
const unshare = () => alice.del(`${API}/tracks/${trackId}/access/${bobId}`);

const range = `track=TRACK&from=${T0 - MIN}&to=${T0 + 90 * MIN}`;
const read = async <T>(who: typeof alice, path: string): Promise<T> => {
  const res = await who.get(`${API}${path.replaceAll("TRACK", trackId)}`);
  expect(res.status, path).toBe(200);
  return res.body as T;
};
const see = async (who: typeof alice) => ({
  points: (await read<PointsResponse>(who, `/points?${range}`)).points,
  raw: (await read<PointsResponse>(who, `/points?${range}&raw=1`)).points,
  full: await read<RawPointsResponse>(who, `/points?${range}&raw=1&detail=1`),
  detail: await read<PointDetail>(who, `/points/detail?track=TRACK&ts=${T0}`),
  readings: (await read<ReadingsResponse>(who, `/readings?${range}`)).readings,
  live: (await read<{ items: LivePosition[] }>(who, "/live")).items,
  segments: (await read<{ items: SegmentOut[] }>(who, `/segments?${range}&source=all`)).items,
  contents: await read<TrackContents>(who, "/tracks/TRACK/contents"),
});

beforeAll(async () => {
  env = await setupTestEnv();
  worker = await startWorker(env.ctx);
  server = createServer(env.app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}${API}`;
  alice = webAgent(env.app);
  await alice.post(`${API}/auth/setup`, { username: "alice", password: "correct horse" });
  bobId = (await alice.post(`${API}/users`, { username: "bob", password: "bobs password", canUpload: true })).body.id;
  bob = webAgent(env.app);
  await bob.post(`${API}/auth/login`, { username: "bob", password: "bobs password" });
  const device = (await alice.post(`${API}/devices`, { name: "Pixel" })).body as CreateDeviceResult;
  trackId = device.track.id;
  const paired = await request(env.app)
    .post(`${API}/devices/pair`)
    .send({ code: device.pairing.code, platform: "android" });
  token = (paired.body as PairResult).token;

  // A walk with everything on every fix, then one bad fix, and a reading taken while still.
  const points = Array.from({ length: 30 }, (_, i) => ({
    ts: T0 + i * MIN,
    lat: -33.8688 + i * 0.0008,
    lon: 151.2093,
    acc: i === 20 ? 5000 : 6,
    vacc: 3,
    alt: 40,
    spd: 1.5,
    brg: 10,
    src: "gps",
    act: "WALKING",
    actConf: 90,
    batt: 77,
    chg: true,
    net: "wifi",
    metrics: { pressure: 1013.2, temp: 21, dist: 100, lux: 5 },
    extra: { ssid: "Home" },
  }));
  expect((await ingest("points", { points })).body.accepted).toBe(30);
  await ingest("readings", { readings: [{ ts: T0 + 60 * MIN, data: { pressure: 1012 } }] });
  await ingest("health", {
    records: [{ metric: "hr", externalId: "a", startTs: T0, endTs: T0 + MIN, offsetsMs: [0], values: [95] }],
  });
  await requestFullRun(env.ctx, trackId);
  await vi.waitFor(
    async () => {
      const t = (await alice.get(`${API}/tracks/${trackId}`)).body as Track;
      if (t.activeVersionId === null) throw new Error("not processed yet");
    },
    { timeout: 15_000, interval: 50 },
  );
  await env.ctx.pool.query(
    `INSERT INTO segments (id, track_id, kind, start_ts, end_ts, mode, source)
     VALUES (gen_random_uuid(), $1, 'move', to_timestamp($2 / 1000.0), to_timestamp($3 / 1000.0), 'walk', 'import')`,
    [trackId, T0, T0 + 29 * MIN],
  );
});

beforeEach(async () => {
  await unshare();
  await setDefault([]);
});

afterAll(async () => {
  server?.closeAllConnections();
  server?.close();
  await worker?.stop();
  await env?.close();
});

describe("what a share shows", () => {
  it("the owner sees everything", async () => {
    const mine = await see(alice);
    expect(mine.points[0]).toMatchObject({ acc: 6, src: "gps", batt: 77 });
    expect(mine.full.points[0]).toMatchObject({ act: "WALKING", actConf: 90, extra: { ssid: "Home" } });
    expect(mine.full.points[0]!.receivedAt).toBeGreaterThan(T0);
    expect(mine.full.flags.find((f) => f.flag === "low_accuracy")?.detail).toMatchObject({ accuracy: 5000 });
    expect(mine.detail.raw).toMatchObject({ acc: 6, vacc: 3, src: "gps", act: "WALKING", extra: { ssid: "Home" } });
    expect(mine.detail.health).toHaveLength(1);
    expect(mine.readings).toHaveLength(31);
    expect(mine.readings[0]!.data).toEqual({
      batt: 77,
      chg: true,
      net: "wifi",
      pressure: 1013.2,
      temp: 21,
      dist: 100,
      lux: 5,
    });
    expect(mine.live[0]).toMatchObject({ acc: 6, batt: 77 });
    expect(mine.segments.some((s) => s.mode === "walk")).toBe(true);
    expect(mine.contents).toMatchObject({ readings: 31, imports: [] });
  });

  it("by default only position, time, speed, altitude and heading, on every endpoint", async () => {
    expect((await share(null)).status).toBe(204);
    const mine = await see(alice);
    const theirs = await see(bob);

    for (const [p, all] of [
      [theirs.points, mine.points],
      [theirs.raw, mine.raw],
    ] as const) {
      expect(p).toEqual(all.map((x) => ({ ...x, acc: null, src: null, batt: null })));
    }
    expect(theirs.raw[0]).toMatchObject({ alt: 40, spd: 1.5, brg: 10 });
    const hidden = { acc: null, src: null, batt: null, act: null, actConf: null, receivedAt: null, extra: null };
    expect(theirs.full.points).toEqual(mine.full.points.map((x) => ({ ...x, ...hidden })));
    expect(theirs.full.flags).toEqual(mine.full.flags.map((f) => ({ ...f, detail: null })));
    expect(theirs.detail.raw).toEqual({
      lat: mine.detail.raw.lat,
      lon: mine.detail.raw.lon,
      alt: 40,
      spd: 1.5,
      brg: 10,
      acc: null,
      vacc: null,
      src: null,
      act: null,
      actConf: null,
      receivedAt: null,
      extra: null,
    });
    expect(theirs.detail).toMatchObject({ readings: [], health: [], import: null });
    expect(theirs.readings).toEqual([]);
    expect(theirs.live).toEqual(mine.live.map((p) => ({ ...p, acc: null, batt: null })));
    expect(theirs.live[0]).toMatchObject({ spd: 1.5, brg: 10 });
    expect(theirs.segments).toEqual(mine.segments.map((s) => ({ ...s, mode: null })));
    expect(theirs.contents).toEqual({ ...mine.contents, readings: null, imports: null });
  });

  it("follows your default as it changes, until the share has its own choice", async () => {
    await share(null);
    const changed = await setDefault(["batt", "batt"]);
    expect((changed.body as MeResponse).shareFields).toEqual(["batt"]);
    expect(((await alice.get(`${API}/auth/me`)).body as MeResponse).shareFields).toEqual(["batt"]);
    let theirs = await see(bob);
    expect(theirs.points[0]).toMatchObject({ batt: 77, acc: null });
    expect(theirs.live[0]).toMatchObject({ batt: 77, acc: null });
    // Charging goes with the battery.
    expect(theirs.readings[0]!.data).toEqual({ batt: 77, chg: true });
    expect(theirs.readings).toHaveLength(30); // not the one with only pressure

    await share(["acc", "pressure"]);
    theirs = await see(bob);
    expect(theirs.points[0]).toMatchObject({ batt: null, acc: 6, src: "gps" });
    expect(theirs.detail.raw).toMatchObject({ vacc: 3, act: null });
    expect(theirs.detail.readings.map((r) => r.key)).toEqual(["pressure"]);
    // Including what was read while the phone was still.
    expect(theirs.readings.at(-1)).toEqual({ ts: T0 + 60 * MIN, data: { pressure: 1012 } });
    await setDefault([]);
    expect((await see(bob)).points[0]!.acc).toBe(6);

    const { items } = (await alice.get(`${API}/tracks/${trackId}/access`)).body as { items: TrackAccessEntry[] };
    expect(items).toEqual([{ userId: bobId, username: "bob", fields: ["acc", "pressure"] }]);
    // An empty choice is a choice: it doesn't follow the default.
    await share([]);
    await setDefault(["batt"]);
    expect((await see(bob)).points[0]!.batt).toBeNull();
  });

  it("with everything ticked, still no health data and no key the registry doesn't know", async () => {
    await share(["acc", "act", "batt", "net", "pressure", "temp", "extra"]);
    const mine = await see(alice);
    const theirs = await see(bob);
    expect(theirs.full.points).toEqual(mine.full.points);
    expect(theirs.segments).toEqual(mine.segments);
    expect(theirs.contents).toEqual(mine.contents);
    expect(theirs.detail.health).toEqual([]);
    expect(mine.detail.readings.map((r) => r.key)).toContain("lux");
    expect(theirs.detail.readings).toEqual(mine.detail.readings.filter((r) => r.key !== "lux"));
    expect(Object.keys(theirs.readings[0]!.data)).not.toContain("lux");
  });

  it("refuses choices that aren't on the list, and a request that doesn't say", async () => {
    for (const fields of [["hr"], ["lux"], ["spd"], ["chg"], [1], "batt", undefined]) {
      expect((await share(fields)).status, String(fields)).toBe(400);
      expect((await alice.patch(`${API}/auth/me`, { shareFields: fields })).status, String(fields)).toBe(400);
    }
    // The old "stop sharing" request must not turn into a share.
    const old = await alice.put(`${API}/tracks/${trackId}/access`, { userId: bobId, access: null });
    expect(old.status).toBe(400);
    expect((await bob.get(`${API}/tracks`)).body.items).toEqual([]);
  });
});

describe("shares are read-only", () => {
  it("refuses every change by a viewer", async () => {
    await share(["acc", "act", "batt", "net", "pressure", "temp", "extra"]);
    const t = `${API}/tracks/${trackId}`;
    const versionId = ((await bob.get(t)).body as Track).activeVersionId;
    const tries = {
      rename: bob.patch(t, { name: "mine now" }),
      remove: bob.del(`${t}?confirm=Pixel`),
      export: bob.get(`${t}/export`),
      shares: bob.get(`${t}/access`),
      share: bob.put(`${t}/access`, { userId: bobId, fields: [] }),
      unshare: bob.del(`${t}/access/${bobId}`),
      processing: bob.get(`${t}/processing`),
      setProcessing: bob.put(`${t}/processing`, { preset: "balanced", stages: [] }),
      process: bob.post(`${t}/process`),
      versions: bob.get(`${t}/versions`),
      activate: bob.post(`${t}/versions/${versionId}/activate`),
      overrides: bob.get(`${t}/overrides`),
      addOverride: bob.post(`${t}/overrides`, { fromTs: T0, toTs: T0 + MIN, action: "exclude" }),
      removeOverride: bob.del(`${t}/overrides/${versionId}`),
    };
    for (const [what, req] of Object.entries(tries)) expect((await req).status, what).toBe(403);
    expect((await alice.get(t)).body).toMatchObject({ name: "Pixel" });
  });
});

describe("the live stream", () => {
  /** Bob's stream: the positions received, and whether the server has ended it. */
  async function open() {
    const login = await fetch(`${base}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", [CLIENT_HEADER]: "web" },
      body: JSON.stringify({ username: "bob", password: "bobs password" }),
    });
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
    expect(cookie).toContain(SESSION_COOKIE);
    const before = env.ctx.live.clientCount;
    const res = await fetch(`${base}/live/stream`, { headers: { cookie } });
    const state = { positions: [] as LivePosition[], ended: false };
    void (async () => {
      let text = "";
      for await (const chunk of res.body!.pipeThrough(new TextDecoderStream())) {
        text += chunk;
        const events = text.split("\n\n");
        text = events.pop()!;
        for (const e of events) {
          const m = /^event: position\ndata: (.*)$/.exec(e);
          if (m) state.positions.push(JSON.parse(m[1]!) as LivePosition);
        }
      }
      state.ended = true;
    })().catch(() => (state.ended = true));
    await expect.poll(() => env.ctx.live.clientCount).toBeGreaterThan(before);
    return state;
  }

  let at = T0 + 91 * MIN;
  const move = async (): Promise<number> => {
    at += MIN;
    await ingest("points", { points: [{ ts: at, lat: -33.8456, lon: 151.2093, acc: 7, spd: 1, brg: 5, batt: 60 }] });
    return at;
  };

  it("sends a viewer only what their share shows", async () => {
    await share(["batt"]);
    const s = await open();
    const ts = await move();
    await expect.poll(() => s.positions).toHaveLength(1);
    expect(s.positions[0]).toMatchObject({ trackId, ts, spd: 1, brg: 5, batt: 60, acc: null });
  });

  it("ends when the share or the default it follows changes, and the next one has the new access", async () => {
    await share(null);
    const first = await open();
    await setDefault(["acc"]);
    await expect.poll(() => first.ended).toBe(true);
    const second = await open();
    await move();
    await expect.poll(() => second.positions).toHaveLength(1);
    expect(second.positions[0]).toMatchObject({ acc: 7, batt: null });

    await share(["batt"]);
    await expect.poll(() => second.ended).toBe(true);
    // With its own choice, the default no longer concerns it.
    const third = await open();
    await setDefault([]);
    await move();
    await expect.poll(() => third.positions).toHaveLength(1);
    expect(third.ended).toBe(false);

    await unshare();
    await expect.poll(() => third.ended).toBe(true);
    const fourth = await open();
    await move();
    await new Promise((r) => setTimeout(r, 200));
    expect(fourth.positions).toEqual([]);
  });

  it("ends when the user is disabled, and doesn't open again", async () => {
    await share(null);
    const s = await open();
    await alice.patch(`${API}/users/${bobId}`, { disabled: true });
    await expect.poll(() => s.ended).toBe(true);
    await move();
    expect(s.positions).toEqual([]);
    expect((await bob.get(`${API}/live/stream`)).status).toBe(401);
  });
});
