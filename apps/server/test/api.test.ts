import {
  type CreateDeviceResult,
  DEFAULT_DEVICE_CONFIG,
  type Device,
  type IngestResult,
  type PairResult,
  PHONE_SOURCE,
  type PointsResponse,
  type Track,
} from "@outside/shared";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestEnv, type TestEnv, webAgent } from "./helpers";

const API = "/api/v1";
const T0 = Date.UTC(2026, 10, 30, 8, 0, 0);
const pt = (i: number, extra: object = {}) => ({
  ts: T0 + i * 5000,
  lat: -33.8688 + i * 0.0005,
  lon: 151.2093 + i * 0.0005,
  acc: 8 + i,
  ...extra,
});

let env: TestEnv;
let admin: ReturnType<typeof webAgent>;
let created: CreateDeviceResult;
let paired: PairResult;

const ingest = (token: string, points: object[]) =>
  request(env.app).post(`${API}/ingest/points`).set("Authorization", `Bearer ${token}`).send({ points });
const pair = (code: string) => request(env.app).post(`${API}/devices/pair`).send({ code, platform: "android" });
const getTrack = async (id: string) => (await admin.get(`${API}/tracks/${id}`)).body as Track;
const getDevice = async (id: string) =>
  ((await admin.get(`${API}/devices`)).body.items as Device[]).find((d) => d.id === id);

beforeAll(async () => {
  env = await setupTestEnv();
});
afterAll(async () => {
  await env?.close();
});

describe("health", () => {
  it("reports db and redis", async () => {
    const res = await request(env.app).get(`${API}/health`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, db: true, redis: true });
  });

  it("returns JSON 404 for unknown endpoints", async () => {
    const res = await request(env.app).get(`${API}/nope`);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("not_found");
  });
});

describe("setup + sessions", () => {
  it("creates the first admin exactly once", async () => {
    expect((await request(env.app).get(`${API}/auth/setup`)).body).toEqual({ needed: true });

    admin = webAgent(env.app);
    const res = await admin.post(`${API}/auth/setup`, {
      username: "alice",
      password: "correct horse",
      timezone: "Australia/Sydney",
    });
    expect(res.status).toBe(201);
    expect(res.body.user).toMatchObject({ username: "alice", role: "admin", canUpload: true });
    expect(res.headers["set-cookie"]?.[0]).toMatch(/outside_session=.*HttpOnly/i);

    expect((await request(env.app).get(`${API}/auth/setup`)).body).toEqual({ needed: false });
    const again = await webAgent(env.app).post(`${API}/auth/setup`, { username: "eve", password: "password123" });
    expect(again.status).toBe(409);
  });

  it("uses the session cookie", async () => {
    const me = await admin.get(`${API}/auth/me`);
    expect(me.status).toBe(200);
    expect(me.body.user.username).toBe("alice");
  });

  it("rejects bad credentials", async () => {
    const res = await webAgent(env.app).post(`${API}/auth/login`, { username: "alice", password: "wrong pass" });
    expect(res.status).toBe(401);
  });

  it("requires the CSRF header on cookie-authenticated writes", async () => {
    const res = await admin.agent.post(`${API}/devices`).send({ name: "No header" });
    expect(res.status).toBe(403);
    expect(res.body.error.message).toMatch(/X-Outside-Client/);
  });
});

describe("devices own their tracks", () => {
  it("creating a device creates its track and a pairing code", async () => {
    const res = await admin.post(`${API}/devices`, { name: "Pixel 8" });
    expect(res.status).toBe(201);
    created = res.body;
    expect(created.device).toMatchObject({ name: "Pixel 8", state: "pending", pairedAt: null });
    expect(created.track).toMatchObject({
      id: created.device.trackId,
      name: "Pixel 8",
      sourceType: "phone",
      access: "owner",
      deviceId: created.device.id,
    });
    expect(created.pairing.qrUri).toContain("outside://pair?");

    const list = (await admin.get(`${API}/tracks`)).body.items as Track[];
    expect(list.map((t) => [t.name, t.deviceId])).toEqual([["Pixel 8", created.device.id]]);
  });

  it("pairs with the one-time code", async () => {
    const res = await pair(created.pairing.code);
    expect(res.status).toBe(201);
    paired = res.body;
    expect(paired.token).toMatch(/^od_/);
    expect(paired).toMatchObject({ deviceId: created.device.id, trackId: created.track.id });
    expect((await pair(created.pairing.code)).status).toBe(404); // single use
    expect(await getDevice(created.device.id)).toMatchObject({ state: "active", platform: "android" });
  });

  it("ingests into the device's track and treats re-sends as duplicates", async () => {
    const points = [pt(0), pt(1), pt(2)];
    const first = await ingest(paired.token, points);
    expect(first.status).toBe(200);
    expect(first.body as IngestResult).toEqual({ accepted: 3, duplicates: 0, rejected: [], configRev: 1 });

    const again = await ingest(paired.token, points);
    expect(again.body).toMatchObject({ accepted: 0, duplicates: 3, rejected: [] });
  });

  it("rejects bad points individually, not the batch", async () => {
    const res = await ingest(paired.token, [pt(3), { ...pt(4), lat: 123 }, { ...pt(5), ts: "soon" }, pt(6)]);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      accepted: 2,
      duplicates: 0,
      rejected: [
        { index: 1, reason: "lat_range" },
        { index: 2, reason: "invalid" },
      ],
    });
  });

  it("caps batch size", async () => {
    const points = Array.from({ length: 1001 }, (_, i) => pt(100 + i));
    expect((await ingest(paired.token, points)).status).toBe(413);
  });

  it("serves the raw points back with exact timestamps", async () => {
    const res = await admin.get(`${API}/points?track=${created.track.id}&from=${T0}&to=${T0 + 3_600_000}`);
    expect(res.status).toBe(200);
    const body = res.body as PointsResponse;
    expect(body.points.map((p) => p.ts)).toEqual([0, 1, 2, 3, 6].map((i) => T0 + i * 5000));
    expect(body.points[0]).toMatchObject({ lat: -33.8688, lon: 151.2093, acc: 8 });
  });

  it("keeps track stats and the live position up to date", async () => {
    const t = await getTrack(created.track.id);
    expect(t.pointCount).toBe(5);
    expect(t.firstTs).toBe(T0);
    expect(t.lastTs).toBe(T0 + 6 * 5000);

    const live = await admin.get(`${API}/live`);
    expect(live.body.items).toEqual([expect.objectContaining({ trackId: created.track.id, ts: T0 + 6 * 5000 })]);
  });

  it("requires a device token to ingest", async () => {
    const res = await admin.post(`${API}/ingest/points`, { points: [pt(50)] });
    expect(res.status).toBe(403);
  });

  it("serves device config to the device", async () => {
    const res = await request(env.app).get(`${API}/device/config`).set("Authorization", `Bearer ${paired.token}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ trackId: created.track.id, configRev: 1 });
  });

  it("lets the device save its own config (bumping configRev)", async () => {
    const res = await request(env.app)
      .patch(`${API}/device/config`)
      .set("Authorization", `Bearer ${paired.token}`)
      .send({ config: { mode: "move" } });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ configRev: 2, config: { mode: "move", upload: { policy: "auto" } } });
    const next = await ingest(paired.token, [pt(40)]);
    expect(next.body.configRev).toBe(2);
  });

  it("fills in settings a device was saved without, and keeps what it sends", async () => {
    const device = () => request(env.app).get(`${API}/device/config`).set("Authorization", `Bearer ${paired.token}`);
    await env.ctx.pool.query("UPDATE devices SET config = config - 'collect' WHERE id = $1", [created.device.id]);
    expect((await device()).body.config.collect).toEqual(DEFAULT_DEVICE_CONFIG.collect);
    const collect = {
      ...DEFAULT_DEVICE_CONFIG.collect,
      battery: false,
      health: { ...DEFAULT_DEVICE_CONFIG.collect.health, steps: { on: true, sources: [PHONE_SOURCE] } },
    };
    await request(env.app)
      .patch(`${API}/device/config`)
      .set("Authorization", `Bearer ${paired.token}`)
      .send({ config: { collect } });
    expect((await device()).body.config).toMatchObject({ mode: "move", collect });
  });

  it("keeps device and track names in sync", async () => {
    await admin.patch(`${API}/devices/${created.device.id}`, { name: "Pixel 9" });
    expect((await getTrack(created.track.id)).name).toBe("Pixel 9");
    await admin.patch(`${API}/tracks/${created.track.id}`, { name: "Main phone", color: "#123456" });
    expect((await getDevice(created.device.id))?.name).toBe("Main phone");
    expect((await getTrack(created.track.id)).color).toBe("#123456");
  });

  it("re-pairing issues a new token for the same device and track", async () => {
    const code = (await admin.post(`${API}/devices/${created.device.id}/pairing-code`)).body.code as string;
    const repaired = (await pair(code)).body as PairResult;
    expect(repaired).toMatchObject({ deviceId: created.device.id, trackId: created.track.id });
    expect((await ingest(paired.token, [pt(70)])).status).toBe(401); // old token is dead
    expect((await ingest(repaired.token, [pt(70)])).body.accepted).toBe(1);
    paired = repaired;
  });

  it("revoked devices can't ingest until re-paired", async () => {
    const revoked = await admin.post(`${API}/devices/${created.device.id}/revoke`);
    expect(revoked.body).toMatchObject({ state: "revoked" });
    expect((await ingest(paired.token, [pt(80)])).status).toBe(401);

    const code = (await admin.post(`${API}/devices/${created.device.id}/pairing-code`)).body.code as string;
    const again = (await pair(code)).body as PairResult;
    expect(await getDevice(created.device.id)).toMatchObject({ state: "active", revokedAt: null });
    expect((await ingest(again.token, [pt(80)])).body.accepted).toBe(1);
  });

  it("in-app login creates a device with its own track", async () => {
    const res = await request(env.app)
      .post(`${API}/auth/device-login`)
      .send({ username: "alice", password: "correct horse", name: "Tablet", platform: "android" });
    expect(res.status).toBe(201);
    const tablet = res.body as PairResult;
    expect(tablet.trackId).not.toBe(created.track.id);
    expect((await getTrack(tablet.trackId)).name).toBe("Tablet");
  });
});

describe("permissions and sharing", () => {
  let bob: ReturnType<typeof webAgent>;
  let bobId: string;

  it("admin creates a user without upload permission", async () => {
    const res = await admin.post(`${API}/users`, { username: "bob", password: "bobs password" });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ role: "user", canUpload: false });
    bobId = res.body.id;
    bob = webAgent(env.app);
    expect((await bob.post(`${API}/auth/login`, { username: "bob", password: "bobs password" })).status).toBe(200);
  });

  it("users without upload permission can't create devices", async () => {
    expect((await bob.post(`${API}/devices`, { name: "Bob phone" })).status).toBe(403);
    expect((await admin.post(`${API}/devices`, { name: "For bob", userId: bobId })).status).toBe(400);
  });

  it("hides tracks that aren't shared", async () => {
    expect((await bob.get(`${API}/tracks`)).body.items).toEqual([]);
    expect((await bob.get(`${API}/tracks/${created.track.id}`)).status).toBe(404);
  });

  it("lists other users for sharing", async () => {
    const res = await admin.get(`${API}/users/directory`);
    expect(res.body.items).toEqual([{ id: bobId, username: "bob", displayName: null }]);
  });

  it("shares allow viewing but not editing", async () => {
    const share = await admin.put(`${API}/tracks/${created.track.id}/access`, { userId: bobId, fields: null });
    expect(share.status).toBe(204);
    const access = await admin.get(`${API}/tracks/${created.track.id}/access`);
    expect(access.body.items).toEqual([{ userId: bobId, username: "bob", fields: null }]);

    const list = (await bob.get(`${API}/tracks`)).body.items as Track[];
    expect(list.map((t) => [t.id, t.access])).toEqual([[created.track.id, "read"]]);
    const pts = await bob.get(`${API}/points?track=${created.track.id}&from=${T0}&to=${T0 + 3_600_000}`);
    expect(pts.body.points.length).toBeGreaterThan(0);
    expect((await bob.patch(`${API}/tracks/${created.track.id}`, { name: "hacked" })).status).toBe(403);
    // Devices are not shared: bob can't see or manage alice's device.
    expect((await bob.get(`${API}/devices`)).body.items).toEqual([]);
    expect((await bob.post(`${API}/devices/${created.device.id}/revoke`)).status).toBe(404);
  });
});

describe("deleting", () => {
  it("deleting a device keeps its track and data", async () => {
    const extra = (await admin.post(`${API}/devices`, { name: "Old phone" })).body as CreateDeviceResult;
    expect((await admin.del(`${API}/devices/${extra.device.id}`)).status).toBe(204);
    const t = await getTrack(extra.track.id);
    expect(t).toMatchObject({ name: "Old phone", deviceId: null });
  });

  it("deleting a track (confirmed by name) removes its device and points", async () => {
    const t = await getTrack(created.track.id);
    expect((await admin.del(`${API}/tracks/${t.id}?confirm=wrong`)).status).toBe(400);
    expect((await admin.del(`${API}/tracks/${t.id}?confirm=${encodeURIComponent(t.name)}`)).status).toBe(204);
    expect((await admin.get(`${API}/tracks/${t.id}`)).status).toBe(404);
    expect(await getDevice(created.device.id)).toBeUndefined();
    expect((await ingest(paired.token, [pt(90)])).status).toBe(401);
    const { rows } = await env.ctx.pool.query("select count(*)::int as n from points where track_id = $1", [t.id]);
    expect(rows[0].n).toBe(0);
  });
});
