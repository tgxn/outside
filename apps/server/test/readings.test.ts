// Phone readings and health records: ingest, reading back, imports and undo
// (docs/adr/0022-fixes-readings-and-health.md).
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CLIENT_HEADER,
  type CreateDeviceResult,
  type HealthSummaryRow,
  type ImportDto,
  INGEST_MAX_READINGS,
  type IngestDataResult,
  type IngestHealthRecord,
  type PairResult,
  type PointDetail,
  type ReadingsResponse,
  type TrackContents,
} from "@outside/shared";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startWorker } from "../src/worker";
import { setupTestEnv, type TestEnv, webAgent } from "./helpers";

const API = "/api/v1";
const T0 = Date.UTC(2026, 10, 30, 8, 0, 0);
const MIN = 60_000;
const TCX = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../packages/importers/test/fixtures/tcx/ride.tcx",
);

let env: TestEnv;
let dataDir: string;
let worker: { stop: () => Promise<void> };
let alice: ReturnType<typeof webAgent>;
let bob: ReturnType<typeof webAgent>;
let trackId: string;
let token: string;

const ingest = (what: "points" | "readings" | "health", body: object) =>
  request(env.app).post(`${API}/ingest/${what}`).set("Authorization", `Bearer ${token}`).send(body);

const readings = async (from = T0 - MIN, to = T0 + 120 * MIN) =>
  ((await alice.get(`${API}/readings?track=${trackId}&from=${from}&to=${to}`)).body as ReadingsResponse).readings;

const summary = async (agent = alice) =>
  (await agent.get(`${API}/health-data/summary`)).body.items as HealthSummaryRow[];

beforeAll(async () => {
  dataDir = await mkdtemp(path.join(tmpdir(), "outside-readings-"));
  env = await setupTestEnv({ DATA_DIR: dataDir });
  worker = await startWorker(env.ctx);
  alice = webAgent(env.app);
  await alice.post(`${API}/auth/setup`, { username: "alice", password: "correct horse" });
  await alice.post(`${API}/users`, { username: "bob", password: "bobs password" });
  bob = webAgent(env.app);
  await bob.post(`${API}/auth/login`, { username: "bob", password: "bobs password" });
  const device = (await alice.post(`${API}/devices`, { name: "Pixel" })).body as CreateDeviceResult;
  trackId = device.track.id;
  const paired = await request(env.app)
    .post(`${API}/devices/pair`)
    .send({ code: device.pairing.code, platform: "android" });
  token = (paired.body as PairResult).token;
});

afterAll(async () => {
  await worker?.stop();
  await env?.close();
  await rm(dataDir, { recursive: true, force: true });
});

describe("phone readings", () => {
  const fix = { ts: T0, lat: -33.8688, lon: 151.2093, batt: 77.4, chg: false, net: "cell" };

  it("a fix's battery and network are stored as a reading at its time; sending it again changes nothing", async () => {
    expect((await ingest("points", { points: [fix] })).body.accepted).toBe(1);
    const stored = [{ ts: T0, data: { batt: 77, chg: false, net: "cell" } }];
    expect(await readings()).toEqual(stored);
    expect((await ingest("points", { points: [{ ...fix, batt: 50 }] })).body.duplicates).toBe(1);
    expect(await readings()).toEqual(stored);
  });

  it("a reading at a fix's time adds what's missing; one without a fix stands alone", async () => {
    const batch = {
      readings: [
        { ts: T0, data: { pressure: 1013.2, batt: 1 } },
        { ts: T0 + 60 * MIN, data: { pressure: 1009.8, humidity: 40 } }, // a key the registry doesn't know
      ],
    };
    const first = await ingest("readings", batch);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ accepted: 1, updated: 1, duplicates: 0, rejected: [] });
    expect(await readings()).toEqual([
      { ts: T0, data: { batt: 77, chg: false, net: "cell", pressure: 1013.2 } },
      { ts: T0 + 60 * MIN, data: { pressure: 1009.8, humidity: 40 } },
    ]);
    expect((await ingest("readings", batch)).body).toMatchObject({ accepted: 0, updated: 0, duplicates: 2 });
    const contents = (await alice.get(`${API}/tracks/${trackId}/contents`)).body as TrackContents;
    expect(contents).toMatchObject({ readings: 2, points: { raw: 1 } });
  });

  it("rejects bad readings by index, caps the batch and needs a device token", async () => {
    const res = await ingest("readings", {
      readings: [
        { ts: T0 + 1, data: { batt: 150 } },
        { ts: T0 + 2, data: {} },
        { ts: Date.now() + 10 * 86_400_000, data: { batt: 5 } },
        { ts: T0 + 90 * MIN, data: { batt: 60 } },
      ],
    });
    expect(res.body as IngestDataResult).toMatchObject({
      accepted: 1,
      rejected: [
        { index: 0, reason: "invalid" },
        { index: 1, reason: "invalid" },
        { index: 2, reason: "ts_future" },
      ],
    });
    const many = Array.from({ length: INGEST_MAX_READINGS + 1 }, (_, i) => ({ ts: T0 + i, data: { batt: 1 } }));
    expect((await ingest("readings", { readings: many })).status).toBe(413);
    expect((await alice.post(`${API}/ingest/readings`, { readings: many.slice(0, 1) })).status).toBe(403);
  });

  it("serves them only to those who can see the track, a week at most", async () => {
    const q = `track=${trackId}&from=${T0}`;
    expect((await bob.get(`${API}/readings?${q}&to=${T0 + MIN}`)).status).toBe(404);
    expect((await alice.get(`${API}/readings?${q}&to=${T0 + 8 * 86_400_000}`)).status).toBe(400);
  });
});

describe("health data", () => {
  const steps: IngestHealthRecord = {
    metric: "steps",
    externalId: "hc-steps-1",
    origin: "com.example.watch",
    startTs: T0,
    endTs: T0 + 10 * MIN,
    modifiedAt: T0 + 11 * MIN,
    value: 900,
  };
  const hr: IngestHealthRecord = {
    metric: "hr",
    externalId: "hc-hr-1",
    origin: "com.example.watch",
    startTs: T0 - 2 * MIN,
    endTs: T0 + 2 * MIN,
    modifiedAt: T0 + 3 * MIN,
    offsetsMs: [0, 90_000, 240_000],
    values: [80, 95, 120],
  };
  const records = async () =>
    (await alice.get(`${API}/health-data?from=${T0 - 60 * MIN}&to=${T0 + 60 * MIN}`)).body.items as object[];

  it("stores records for the user; a repeat changes nothing and only a newer edit replaces one", async () => {
    expect((await ingest("health", { records: [steps, hr] })).body).toMatchObject({ accepted: 2, rejected: [] });
    expect(await records()).toMatchObject([
      { metric: "hr", source: "health-connect", values: [80, 95, 120], value: null },
      { metric: "steps", source: "health-connect", value: 900, values: null },
    ]);
    const older = { ...steps, value: 1, modifiedAt: steps.modifiedAt! - 1 };
    expect((await ingest("health", { records: [hr, older] })).body).toMatchObject({ accepted: 0, duplicates: 2 });
    const newer = { ...steps, value: 950, modifiedAt: steps.modifiedAt! + 1 };
    expect((await ingest("health", { records: [newer] })).body).toMatchObject({ accepted: 0, updated: 1 });
    expect(await records()).toMatchObject([{ metric: "hr" }, { metric: "steps", value: 950 }]);
  });

  it("rejects a record that is neither one value nor a matching series", async () => {
    const bad = [
      { ...steps, externalId: "a", value: undefined },
      { ...hr, externalId: "b", value: 80 },
      { ...hr, externalId: "c", values: [80] },
      { ...steps, externalId: "d", endTs: T0 - 1 },
      { ...steps, externalId: "e", metric: "mood" },
    ];
    const res = await ingest("health", { records: bad });
    expect(res.body).toMatchObject({ accepted: 0, rejected: bad.map((_, index) => ({ index, reason: "invalid" })) });
  });

  it("shows the nearest values on your own points, and never to someone you share the track with", async () => {
    const detail = async (agent: typeof alice) =>
      (await agent.get(`${API}/points/detail?track=${trackId}&ts=${T0}`)).body as PointDetail;
    const mine = await detail(alice);
    expect(mine.health).toEqual([{ metric: "hr", value: 95, ts: T0 - 30_000, origin: "com.example.watch" }]);
    expect(mine.readings).toEqual([
      { key: "batt", value: 77, ts: T0 },
      { key: "chg", value: false, ts: T0 },
      { key: "net", value: "cell", ts: T0 },
      { key: "pressure", value: 1013.2, ts: T0 },
    ]);
    const bobId = (await bob.get(`${API}/auth/me`)).body.user.id as string;
    await alice.put(`${API}/tracks/${trackId}/access`, { userId: bobId, access: "read" });
    const theirs = await detail(bob);
    expect(theirs.ts).toBe(T0);
    expect(theirs.health).toEqual([]);
    expect(await summary(bob)).toEqual([]);
  });

  it("opens the fix nearest the time asked for", async () => {
    const at = (min: number) => ({ ts: T0 + min * MIN, lat: -33.8688, lon: 151.2093 });
    await ingest("points", { points: [at(20), at(30), at(40)] });
    const nearest = async (min: number) =>
      (((await alice.get(`${API}/points/detail?track=${trackId}&ts=${T0 + min * MIN}`)).body as PointDetail).ts - T0) /
      MIN;
    expect([await nearest(31), await nearest(26), await nearest(39)]).toEqual([30, 30, 40]);
  });

  it("sums up by metric and origin, and deletes one of those at a time", async () => {
    expect(await summary()).toMatchObject([
      { metric: "hr", source: "health-connect", origin: "com.example.watch", records: 1, values: 3 },
      { metric: "steps", source: "health-connect", origin: "com.example.watch", records: 1, values: 1 },
    ]);
    const url = `${API}/health-data?metric=hr&source=health-connect`;
    const withOrigin = `${url}&origin=com.example.watch`;
    expect((await alice.del(withOrigin)).status).toBe(400); // not confirmed
    expect((await alice.del(`${url}&confirm=1`)).body).toEqual({ deleted: 0 }); // no origin: only those without one
    expect((await bob.del(`${withOrigin}&confirm=1`)).body).toEqual({ deleted: 0 });
    expect((await alice.del(`${withOrigin}&confirm=1`)).body).toEqual({ deleted: 1 });
    expect((await summary()).map((r) => r.metric)).toEqual(["steps"]);
  });
});

describe("importing a workout", () => {
  let imp: ImportDto;

  async function importRide(): Promise<ImportDto> {
    const wait = async (id: string, status: ImportDto["status"]) => {
      for (let i = 0; i < 200; i++) {
        const x = (await alice.get(`${API}/imports/${id}`)).body as ImportDto;
        if (x.status === status) return x;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error(`import ${id} never became ${status}`);
    };
    const res = await alice.agent.post(`${API}/imports`).set(CLIENT_HEADER, "web").attach("files", TCX);
    const id = (res.body as ImportDto).id;
    await wait(id, "ready");
    await alice.post(`${API}/imports/${id}/run`, { sections: [{ importerId: "tcx", mapping: {}, options: {} }] });
    return wait(id, "done");
  }

  it("keeps heart rate as the user's health data, even where the file has no position", async () => {
    imp = await importRide();
    expect(imp.stats).toMatchObject({ inserted: { points: 2, activities: 1, health: 3 }, rejected: 0 });
    const hr = (await summary()).find((r) => r.metric === "hr")!;
    expect(hr).toMatchObject({ source: "import", origin: "tcx:edge-530:3333", values: 2 });
  });

  it("importing it again adds nothing", async () => {
    const again = await importRide();
    expect(again.stats!.inserted.health ?? 0).toBe(0);
    expect(again.stats).toMatchObject({ duplicates: { points: 2, health: 3 } });
  });

  it("undo removes its readings and health data, and nothing else", async () => {
    await alice.del(`${API}/imports/${imp.id}/data`);
    for (let i = 0; i < 200; i++) {
      if ((await alice.get(`${API}/imports/${imp.id}`)).body.status === "undone") break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect((await summary()).map((r) => [r.metric, r.source])).toEqual([["steps", "health-connect"]]);
    const left = await env.ctx.pool.query("SELECT count(*)::int AS n FROM device_readings WHERE import_id IS NOT NULL");
    expect(left.rows).toEqual([{ n: 0 }]);
    expect(await readings()).toHaveLength(3);
  });
});
