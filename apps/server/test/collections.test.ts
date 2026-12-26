import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CLIENT_HEADER,
  type CreateDeviceResult,
  type Collection,
  type CollectionsResponse,
  type FeatureListResponse,
  type GeoFeatureCollection,
  type ImportDto,
  type NoteRow,
  type PairResult,
  type PlaceListResponse,
  type PointDetail,
  type Track,
  type TrackContents,
} from "@outside/shared";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { processDirty } from "../src/modules/processing/service";
import { startWorker } from "../src/worker";
import { setupTestEnv, type TestEnv, webAgent } from "./helpers";

const API = "/api/v1";
const FIXTURES = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../packages/importers/test/fixtures",
);

let env: TestEnv;
let dataDir: string;
let worker: { stop: () => Promise<void> };
let alice: ReturnType<typeof webAgent>;
let bob: ReturnType<typeof webAgent>;
let phone: CreateDeviceResult;
let pair: PairResult;

async function runImport(files: string[], sections: object[]): Promise<ImportDto> {
  let req = alice.agent.post(`${API}/imports`).set(CLIENT_HEADER, "web");
  for (const f of files) req = req.attach("files", path.join(FIXTURES, f));
  const created = (await req).body as ImportDto;
  const wait = async (status: string) => {
    for (let i = 0; i < 200; i++) {
      const imp = (await alice.get(`${API}/imports/${created.id}`)).body as ImportDto;
      if (imp.status === status) return imp;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`import never reached ${status}`);
  };
  await wait("ready");
  await alice.post(`${API}/imports/${created.id}/run`, { sections });
  return wait("done");
}

beforeAll(async () => {
  dataDir = await mkdtemp(path.join(tmpdir(), "outside-collections-"));
  env = await setupTestEnv({ DATA_DIR: dataDir });
  worker = await startWorker(env.ctx);
  alice = webAgent(env.app);
  await alice.post(`${API}/auth/setup`, { username: "alice", password: "correct horse", timezone: "Australia/Perth" });
  await alice.post(`${API}/users`, { username: "bob", password: "bobs password" });
  bob = webAgent(env.app);
  await bob.post(`${API}/auth/login`, { username: "bob", password: "bobs password" });
  phone = (await alice.post(`${API}/devices`, { name: "Phone" })).body as CreateDeviceResult;
  pair = (await request(env.app).post(`${API}/devices/pair`).send({ code: phone.pairing.code })).body as PairResult;
});

afterAll(async () => {
  await worker?.stop();
  await env?.close();
  await rm(dataDir, { recursive: true, force: true });
});

const collections = async (agent = alice) =>
  ((await agent.get(`${API}/collections`)).body as CollectionsResponse).collections;
const collection = async (name: string) => (await collections()).find((m) => m.name === name);
const geojson = async (id: string) =>
  (await alice.get(`${API}/collections/${id}/geojson`)).body as GeoFeatureCollection;

async function undo(id: string): Promise<void> {
  await alice.del(`${API}/imports/${id}/data`);
  for (let i = 0; i < 100; i++) {
    if (((await alice.get(`${API}/imports/${id}`)).body as ImportDto).status === "undone") return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("undo never finished");
}

describe("My places", () => {
  it("everyone has one, and new places and notes that name no collection go there", async () => {
    const mine = (await collections()).filter((m) => m.system === "my-places");
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ name: "My places", folderId: null, placeCount: 0, noteCount: 0 });
    expect((await collections(bob)).map((m) => [m.name, m.system])).toEqual([["My places", "my-places"]]);

    const note = (await alice.post(`${API}/notes`, { title: "Coffee", body: "Flat white", lat: -31.95, lon: 115.86 }))
      .body as NoteRow;
    expect(note).toMatchObject({ title: "Coffee", collectionIds: [mine[0]!.id] });
    expect((await alice.post(`${API}/notes`, { lat: 0, lon: 0 })).status).toBe(400);
    expect((await collection("My places"))!.noteCount).toBe(1);
  });
});

describe("notes", () => {
  it("lists, edits, styles, moves between collections and deletes notes; only their owner sees them", async () => {
    const trip = (await alice.post(`${API}/collections`, { name: "Trip notes" })).body as Collection;
    const [note] = ((await alice.get(`${API}/notes/list`)).body as { items: NoteRow[] }).items;
    expect(note).toMatchObject({ title: "Coffee", body: "Flat white", lat: -31.95, lon: 115.86 });
    const ts = Date.parse("2026-11-01T01:00:00Z");
    const edited = (
      await alice.patch(`${API}/notes/${note!.id}`, { title: "Coffee stop", ts, style: { color: "#ff00ff" } })
    ).body as NoteRow;
    expect(edited).toMatchObject({ title: "Coffee stop", ts, style: { color: "#ff00ff" } });
    await alice.post(`${API}/notes/collections`, { noteIds: [note!.id], add: [trip.id] });
    expect(((await alice.get(`${API}/notes/list?collection=${trip.id}`)).body as { total: number }).total).toBe(1);
    expect(((await alice.get(`${API}/notes/list?q=STOP`)).body as { total: number }).total).toBe(1);
    const fc = await geojson(trip.id);
    expect(fc.features.map((f) => f.properties)).toEqual([
      expect.objectContaining({ kind: "note", id: note!.id, name: "Coffee stop", ts, styleColor: "#ff00ff" }),
    ]);
    expect((await bob.get(`${API}/notes/${note!.id}`)).status).toBe(404);
    expect((await bob.patch(`${API}/notes/${note!.id}`, { title: "Mine" })).status).toBe(404);
    expect((await alice.del(`${API}/notes/${note!.id}`)).status).toBe(204);
    expect((await collection("Trip notes"))!.noteCount).toBe(0);
    await alice.del(`${API}/collections/${trip.id}`);
  });
});

describe("imports make collections", () => {
  let first: ImportDto;
  let trip: Collection;

  it("a My Maps file becomes one collection: pins are places, lines and areas belong to it", async () => {
    first = await runImport(["kml/Test Trip.kmz"], [{ importerId: "kml", mapping: {}, options: {} }]);
    expect(first.stats).toMatchObject({ inserted: { places: 1, features: 2 } });
    trip = (await collection("Test Trip"))!;
    expect(trip).toMatchObject({
      folderName: "My Maps",
      importId: first.id,
      placeCount: 1,
      lineCount: 1,
      areaCount: 1,
    });
    const fc = await geojson(trip.id);
    const byKind = fc.features.map((f) => [f.properties.kind, f.geometry.type, f.properties.name]);
    expect(byKind).toEqual([
      ["place", "Point", "Lookout"],
      ["feature", "LineString", "Path"],
      ["feature", "Polygon", "Park"],
    ]);
    // My Maps colours become the items' own style; the source's properties all stay.
    const [pin, line, park] = fc.features;
    expect(pin!.properties).toMatchObject({ source: "kml", styleColor: "#DB4436", styleIcon: "pin" });
    expect(line!.properties).toMatchObject({ styleColor: "#0ba9cc", color: "#0ba9cc", folder: "Day 1" });
    expect(park!.properties.styleColor).toBeUndefined();
    const place = (await alice.get(`${API}/places/${String(pin!.properties.id)}`)).body;
    expect(place.details).toMatchObject({ rating: "5", folder: "Day 1" });
  });

  it("importing the same file again finds what's there, and fills in a pin's missing style", async () => {
    // As for pins imported before icons were kept: no style of their own.
    const pinId = String((await geojson(trip.id)).features[0]!.properties.id);
    await alice.patch(`${API}/places/${pinId}`, { style: null });
    const again = await runImport(["kml/Test Trip.kmz"], [{ importerId: "kml", mapping: {}, options: {} }]);
    expect(again.stats).toMatchObject({ inserted: {}, duplicates: { places: 1, features: 2 } });
    expect((await collections()).filter((m) => m.name === "Test Trip")).toHaveLength(1);
    expect((await alice.get(`${API}/places/${pinId}`)).body.style).toEqual({ color: "#DB4436", icon: "pin" });
  });

  it("lists, moves, styles and deletes lines and areas", async () => {
    const list = (await alice.get(`${API}/features/list?collection=${trip.id}`)).body as FeatureListResponse;
    expect(list.items.map((f) => [f.kind, f.name, f.geometryType])).toEqual([
      ["line", "Path", "LineString"],
      ["area", "Park", "Polygon"],
    ]);
    expect(list.items[0]!.lengthM).toBeGreaterThan(0);
    expect(list.items[1]!.areaM2).toBeGreaterThan(0);
    const line = list.items[0]!;
    const styled = (await alice.patch(`${API}/features/${line.id}`, { style: { color: "#123456", width: 4 } })).body;
    expect(styled.style).toEqual({ color: "#123456", width: 4 });
    expect((await alice.patch(`${API}/features/${line.id}`, { style: null })).body.style).toBeNull();
    const bulk = await alice.post(`${API}/styles`, { features: [line.id], style: { opacity: 0.5, icon: "star" } });
    expect(bulk.body).toEqual({ updated: 1 });
    // Lines have no marker.
    const relisted = (await alice.get(`${API}/features/list?collection=${trip.id}`)).body as FeatureListResponse;
    expect(relisted.items[0]!.style).toEqual({ opacity: 0.5 });
    const other = (await alice.post(`${API}/collections`, { name: "Walks" })).body as Collection;
    await alice.patch(`${API}/features/${line.id}`, { collectionId: other.id });
    expect(await collection("Walks")).toMatchObject({ lineCount: 1 });
    expect((await bob.patch(`${API}/features/${line.id}`, { collectionId: other.id })).status).toBe(404);
    expect((await bob.get(`${API}/features/list?collection=${trip.id}`)).status).toBe(404);
    // Deleting a collection deletes its lines and areas.
    await alice.del(`${API}/collections/${other.id}`);
    expect((await env.ctx.pool.query("SELECT 1 FROM collection_features WHERE id = $1", [line.id])).rowCount).toBe(0);
  });

  it("undoing the import removes its collection with its places, lines and areas", async () => {
    await undo(first.id);
    expect(await collection("Test Trip")).toBeUndefined();
    expect(
      (await env.ctx.pool.query("SELECT 1 FROM collection_features WHERE collection_id = $1", [trip.id])).rowCount,
    ).toBe(0);
    const left = (await alice.get(`${API}/places/list?source=kml`)).body as PlaceListResponse;
    expect(left.items).toEqual([]);
  });

  it("merging a collection moves its places, lines and areas", async () => {
    const imp = await runImport(["kml/Test Trip.kmz"], [{ importerId: "kml", mapping: {}, options: {} }]);
    expect(imp.stats).toMatchObject({ inserted: { places: 1, features: 2 } });
    const from = (await collection("Test Trip"))!;
    const into = (await alice.post(`${API}/collections`, { name: "Holidays", description: "Every trip" }))
      .body as Collection;
    const merged = (await alice.post(`${API}/collections/${from.id}/merge`, { into: into.id })).body as Collection;
    expect(merged).toMatchObject({ name: "Holidays", placeCount: 1, lineCount: 1, areaCount: 1 });
    expect(await collection("Test Trip")).toBeUndefined();
  });
});

describe("tracks and content", () => {
  it("serves visits & trips for a day and the days that have data", async () => {
    await runImport(
      ["google-semantic/Semantic Location History/2021/2021_MARCH.json"],
      [
        {
          importerId: "google-semantic",
          mapping: { "google:deviceTag:111111111": { kind: "existing", trackId: phone.track.id } },
          options: { places: true },
        },
      ],
    );
    const segs = (
      await alice.get(
        `${API}/segments?track=${phone.track.id}&from=${Date.parse("2021-03-01T00:00:00Z")}&to=${Date.parse("2021-03-02T00:00:00Z")}`,
      )
    ).body;
    expect(
      segs.items.map((s: { kind: string; placeName: string | null; mode: string | null }) => [
        s.kind,
        s.placeName,
        s.mode,
      ]),
    ).toEqual([
      ["stay", "Test Cafe", null],
      ["move", null, "in_train"],
    ]);

    // Points on two Perth days: 2026-11-30 23:30 UTC is already 1 December in Perth.
    await request(env.app)
      .post(`${API}/ingest/points`)
      .set("Authorization", `Bearer ${pair.token}`)
      .send({
        points: [
          { ts: Date.parse("2026-11-29T02:00:00Z"), lat: -31.95, lon: 115.86 },
          { ts: Date.parse("2026-11-30T23:30:00Z"), lat: -31.95, lon: 115.86 },
          { ts: Date.parse("2026-11-30T23:40:00Z"), lat: -31.95, lon: 115.86 },
        ],
      });
    await processDirty(env.ctx); // the worker's 30 s tick, now
    const days = (await alice.get(`${API}/days?tracks=${phone.track.id}`)).body.items;
    expect(days.map((d: { day: string; count: number }) => [d.day, d.count])).toEqual([
      ["2026-11-29", 1],
      ["2026-12-01", 2],
    ]);
    const prev = (
      await alice.get(
        `${API}/days?tracks=${phone.track.id}&to=${Date.parse("2026-11-30T16:00:00Z")}&order=desc&limit=1`,
      )
    ).body.items;
    expect(prev).toEqual([{ day: "2026-11-29", count: 1 }]);
    expect((await bob.get(`${API}/days?tracks=${phone.track.id}`)).body.items).toEqual([]);
  });

  it("says what a track holds: points, visits and trips, years, and where they came from", async () => {
    const c = (await alice.get(`${API}/tracks/${phone.track.id}/contents`)).body as TrackContents;
    expect(c.points).toMatchObject({ raw: 3, processed: 3 });
    expect(c.livePoints).toBe(3);
    expect(c.segments.filter((s) => s.source === "import").map((s) => [s.kind, s.count])).toEqual([
      ["move", 1],
      ["stay", 1],
    ]);
    expect(c.placesVisited).toBeGreaterThanOrEqual(1); // Test Cafe, plus any place the found stays matched
    expect(c.years.map((y) => [y.year, y.days])).toEqual([[2026, 2]]);
    expect(c.imports).toHaveLength(1);
    expect(c.imports![0]).toMatchObject({ points: 0, segments: 2 });
    expect(c.imports![0]!.label).toContain("2021_MARCH.json");
    expect((await bob.get(`${API}/tracks/${phone.track.id}/contents`)).status).toBe(404);
    // The track list carries the processing preset.
    const track = ((await alice.get(`${API}/tracks`)).body.items as Track[]).find((t) => t.id === phone.track.id)!;
    expect(track.processing).toEqual({ preset: "phone-good", custom: false });
  });

  it("tells everything about one point, and processed points keep their altitude", async () => {
    const at = Date.parse("2026-11-30T23:30:00Z");
    const d = (await alice.get(`${API}/points/detail?track=${phone.track.id}&ts=${at + 120_000}`)).body as PointDetail;
    expect(d.ts).toBe(at); // the nearest raw point
    expect(d.raw).toMatchObject({ lat: -31.95, lon: 115.86 });
    expect(d.prev).toMatchObject({ dtMs: at - Date.parse("2026-11-29T02:00:00Z"), distM: 0 });
    expect(d.next).toMatchObject({ dtMs: 600_000, distM: 0 });
    expect(d.import).toBeNull();
    expect(d.processed).not.toBeNull();
    expect((await alice.get(`${API}/points/detail?track=${phone.track.id}&ts=${at - 5 * 3_600_000}`)).status).toBe(404);
    expect((await bob.get(`${API}/points/detail?track=${phone.track.id}&ts=${at}`)).status).toBe(404);

    const day = Date.parse("2026-11-20T04:00:00Z");
    await request(env.app)
      .post(`${API}/ingest/points`)
      .set("Authorization", `Bearer ${pair.token}`)
      .send({
        points: [
          { ts: day, lat: -31.9, lon: 115.8, alt: 42, batt: 80 },
          { ts: day + 60_000, lat: -31.901, lon: 115.801, alt: 44, batt: 79 },
        ],
      });
    await processDirty(env.ctx);
    const pts = (await alice.get(`${API}/points?track=${phone.track.id}&from=${day - 1}&to=${day + 120_000}`)).body;
    expect(pts.raw).toBe(false);
    expect(pts.points.map((p: { alt: number | null; batt: number | null }) => [p.alt, p.batt])).toEqual([
      [42, 80],
      [44, 79],
    ]);
  });

  it("gives an imported Saved places list a star, and keeps Google's date and fields", async () => {
    await runImport(
      ["google-maps-places/Saved Places.json"],
      [{ importerId: "google-maps-places", mapping: {}, options: {} }],
    );
    const saved = (await collection("Saved places"))!;
    expect(saved).toMatchObject({ folderName: "Google Maps", icon: "star" });
    const fc = await geojson(saved.id);
    const old = fc.features.find((f) => f.properties.name === "Old Format Place")!;
    expect(old.properties.ts).toBe(Date.parse("2019-01-01T00:00:00Z"));
    const detail = (await alice.get(`${API}/places/${String(old.properties.id)}`)).body;
    expect(detail.details).toMatchObject({ Published: "2019-01-01T00:00:00Z", Title: "Old Format Place" });
  });
});
