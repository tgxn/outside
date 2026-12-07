import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CLIENT_HEADER,
  type CreateDeviceResult,
  type GeoFeatureCollection,
  type ImportDto,
  type LibraryResponse,
  type MapDetail,
  type MapSummary,
  type PairResult,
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
  dataDir = await mkdtemp(path.join(tmpdir(), "outside-maps-"));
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

describe("maps", () => {
  let personal: MapSummary;

  it("gives everyone a personal map with their phones and their own places", async () => {
    const list = (await alice.get(`${API}/maps`)).body.items as MapSummary[];
    expect(list).toHaveLength(1);
    personal = list[0]!;
    expect(personal).toMatchObject({ name: "Personal", kind: "personal" });
    const detail = (await alice.get(`${API}/maps/${personal.id}`)).body as MapDetail;
    expect(detail.items.map((i) => [i.kind, i.name])).toEqual([
      ["own_content", "My places & notes"],
      ["track", "Phone"],
    ]);
    // A phone added later joins the personal map too.
    await alice.post(`${API}/devices`, { name: "Tablet" });
    const again = (await alice.get(`${API}/maps/${personal.id}`)).body as MapDetail;
    expect(again.items.map((i) => i.name)).toEqual(["My places & notes", "Phone", "Tablet"]);
    expect((await alice.del(`${API}/maps/${personal.id}`)).status).toBe(409);
  });

  it("creates maps, adds, toggles and removes items; only the owner sees them", async () => {
    const m = (await alice.post(`${API}/maps`, { name: "Trip" })).body as MapDetail;
    expect(m).toMatchObject({ name: "Trip", kind: "standard", items: [] });
    const item = (await alice.post(`${API}/maps/${m.id}/items`, { kind: "track", refId: phone.track.id })).body;
    expect(item).toMatchObject({ kind: "track", name: "Phone", visible: true, color: phone.track.color });
    expect((await alice.post(`${API}/maps/${m.id}/items`, { kind: "track", refId: phone.track.id })).status).toBe(409);
    expect((await alice.post(`${API}/maps/${m.id}/items`, { kind: "layer", refId: phone.track.id })).status).toBe(404);
    const hidden = (
      await alice.patch(`${API}/maps/${m.id}/items/${item.id}`, { visible: false, style: { color: "#123456" } })
    ).body;
    expect(hidden).toMatchObject({ visible: false, color: "#123456" });
    const starred = (
      await alice.patch(`${API}/maps/${m.id}/items/${item.id}`, { style: { icon: "star", size: 1.5, width: 4 } })
    ).body;
    expect(starred.style).toEqual({ icon: "star", size: 1.5, width: 4 });
    expect((await alice.patch(`${API}/maps/${m.id}/items/${item.id}`, { style: { icon: "rocket" } })).status).toBe(400);
    expect((await bob.get(`${API}/maps/${m.id}`)).status).toBe(404);
    await alice.del(`${API}/maps/${m.id}/items/${item.id}`);
    expect(((await alice.get(`${API}/maps/${m.id}`)).body as MapDetail).items).toEqual([]);
    expect((await alice.patch(`${API}/maps/${m.id}`, { name: "Trip 2023" })).body.name).toBe("Trip 2023");
    expect((await alice.del(`${API}/maps/${m.id}`)).status).toBe(204);
  });

  it("deleting a track removes it from maps", async () => {
    const tablet = ((await alice.get(`${API}/maps/${personal.id}`)).body as MapDetail).items.find(
      (i) => i.name === "Tablet",
    )!;
    await alice.del(`${API}/tracks/${tablet.refId}?confirm=Tablet`);
    const left = (await env.ctx.pool.query("SELECT 1 FROM map_items WHERE ref_id = $1", [tablet.refId])).rowCount;
    expect(left).toBe(0);
  });
});

describe("imports create maps; library and content", () => {
  let kmlImport: ImportDto;

  it("a My Maps import becomes a map with its layer (and its pins' tag)", async () => {
    kmlImport = await runImport(
      ["kml/Test Trip.kmz"],
      [{ importerId: "kml", mapping: {}, options: { pointsAs: "places", maps: "perFile" } }],
    );
    const maps = (await alice.get(`${API}/maps`)).body.items as MapSummary[];
    const trip = maps.find((m) => m.name === "Test Trip")!;
    expect(trip).toMatchObject({ importId: kmlImport.id, itemCount: 2 });
    const detail = (await alice.get(`${API}/maps/${trip.id}`)).body as MapDetail;
    expect(detail.items.map((i) => [i.kind, i.name, i.count])).toEqual([
      ["layer", "Test Trip", 2],
      ["tag", "My Maps ▸ Test Trip", 1],
    ]);
    const layer = (await alice.get(`${API}/layers/${detail.items[0]!.refId}/features`)).body as GeoFeatureCollection;
    expect(layer.features.map((f) => f.geometry.type).sort()).toEqual(["LineString", "Polygon"]);
    const pins = (await alice.get(`${API}/places?tag=${detail.items[1]!.refId}`)).body as GeoFeatureCollection;
    expect(pins.features.map((f) => f.properties.name)).toEqual(["Lookout"]);
  });

  it("the library lists maps, layers, tags, place sources and tracks", async () => {
    await runImport(
      ["google-saved-lists/Tall Things.csv"],
      [{ importerId: "google-saved-lists", mapping: {}, options: {} }],
    );
    const lib = (await alice.get(`${API}/library`)).body as LibraryResponse;
    expect(lib.maps.map((m) => m.name)).toEqual(["Personal", "Test Trip"]);
    expect(lib.layers).toEqual([
      expect.objectContaining({ name: "Test Trip", featureCount: 2, mapIds: [expect.any(String)] }),
    ]);
    expect(lib.tags.map((t) => [t.groupName, t.name, t.placeCount])).toEqual([
      ["Google lists", "Tall Things", 2],
      ["My Maps", "Test Trip", 1],
    ]);
    expect(lib.placeSources).toEqual(
      expect.arrayContaining([
        { source: "google-saved", count: 2 },
        { source: "kml", count: 1 },
      ]),
    );
    expect(lib.tracks.map((t) => t.name)).toEqual(["Phone", "Test Trip"]); // the KMZ has a timed gx:Track
    expect((await alice.get(`${API}/places`)).status).toBe(400);
    // A set of places by source can go on a map too.
    const personalId = lib.maps.find((m) => m.kind === "personal")!.id;
    const bySource = (
      await alice.post(`${API}/maps/${personalId}/items`, { kind: "own_content", params: { source: "google-saved" } })
    ).body;
    expect(bySource).toMatchObject({ name: "Google saved places", count: 2 });
  });

  it("undoing the import deletes its map and layer, and removes the layer from other maps", async () => {
    const maps = (await alice.get(`${API}/maps`)).body.items as MapSummary[];
    const personalId = maps.find((m) => m.kind === "personal")!.id;
    const layerId = ((await alice.get(`${API}/library`)).body as LibraryResponse).layers[0]!.id;
    await alice.post(`${API}/maps/${personalId}/items`, { kind: "layer", refId: layerId });
    await alice.del(`${API}/imports/${kmlImport.id}/data`);
    for (let i = 0; i < 100; i++) {
      if (((await alice.get(`${API}/imports/${kmlImport.id}`)).body as ImportDto).status === "undone") break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const after = (await alice.get(`${API}/maps`)).body.items as MapSummary[];
    expect(after.map((m) => m.name)).toEqual(["Personal"]);
    const items = ((await alice.get(`${API}/maps/${personalId}`)).body as MapDetail).items;
    expect(items.some((i) => i.kind === "layer")).toBe(false);
  });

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
    expect(c.segments.filter((s) => s.source === "google").map((s) => [s.kind, s.count])).toEqual([
      ["move", 1],
      ["stay", 1],
    ]);
    expect(c.placesVisited).toBeGreaterThanOrEqual(1); // Test Cafe, plus any place the found stays matched
    expect(c.years.map((y) => [y.year, y.days])).toEqual([[2026, 2]]);
    expect(c.imports).toHaveLength(1);
    expect(c.imports[0]).toMatchObject({ points: 0, segments: 2 });
    expect(c.imports[0]!.label).toContain("2021_MARCH.json");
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

  it("puts an imported Saved places list on the personal map, and keeps Google's date and fields", async () => {
    await runImport(
      ["google-maps-places/Saved Places.json"],
      [{ importerId: "google-maps-places", mapping: {}, options: {} }],
    );
    const personalId = ((await alice.get(`${API}/maps`)).body.items as MapSummary[]).find(
      (m) => m.kind === "personal",
    )!.id;
    const items = ((await alice.get(`${API}/maps/${personalId}`)).body as MapDetail).items;
    expect(items.filter((i) => i.kind === "tag").map((i) => i.name)).toContain("Google Maps ▸ Saved places");
    const lib = (await alice.get(`${API}/library`)).body as LibraryResponse;
    const saved = lib.tags.find((t) => t.name === "Saved places")!;
    const fc = (await alice.get(`${API}/places?tag=${saved.id}`)).body as GeoFeatureCollection;
    const old = fc.features.find((f) => f.properties.name === "Old Format Place")!;
    expect(old.properties.savedTs).toBe(Date.parse("2019-01-01T00:00:00Z"));
    const detail = (await alice.get(`${API}/places/${String(old.properties.id)}`)).body;
    expect(detail.details).toMatchObject({ Published: "2019-01-01T00:00:00Z", Title: "Old Format Place" });
  });
});
