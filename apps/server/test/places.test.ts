// Collections and their places (docs/adr/0018-tracks-and-collections.md).
import type {
  Collection,
  CollectionsResponse,
  Folder,
  GeoFeatureCollection,
  PlaceDetail,
  PlaceListResponse,
  PlaceRow,
  SyncPullResult,
} from "@outside/shared";
import { v7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestEnv, type TestEnv, webAgent } from "./helpers";

const API = "/api/v1";

let env: TestEnv;
let alice: ReturnType<typeof webAgent>;
let bob: ReturnType<typeof webAgent>;

const list = (q = "") => alice.get(`${API}/places/list${q}`).then((r) => r.body as PlaceListResponse);
const names = (r: PlaceListResponse) => r.items.map((p) => p.name);
const newTag = (b: object) => alice.post(`${API}/collections`, b).then((r) => r.body as Collection);
const collections = () => alice.get(`${API}/collections`).then((r) => r.body as CollectionsResponse);
const newPlace = (b: object) => alice.post(`${API}/places`, b).then((r) => r.body as PlaceRow);

beforeAll(async () => {
  env = await setupTestEnv();
  alice = webAgent(env.app);
  await alice.post(`${API}/auth/setup`, { username: "alice", password: "correct horse" });
  await alice.post(`${API}/users`, { username: "bob", password: "bobs password" });
  bob = webAgent(env.app);
  await bob.post(`${API}/auth/login`, { username: "bob", password: "bobs password" });
});
afterAll(async () => {
  await env?.close();
});

describe("collections and places", () => {
  let folder: Folder;
  let food: Collection;
  let cafes: Collection;
  let myPlaces: Collection;
  let cafe: PlaceRow;
  let park: PlaceRow;

  it("creates collections, folders and places; a place with no collection goes in My places", async () => {
    myPlaces = (await collections()).collections.find((m) => m.system === "my-places")!;
    expect(myPlaces).toMatchObject({ name: "My places", placeCount: 0 });
    folder = (await alice.post(`${API}/folders`, { name: "Eating" })).body as Folder;
    food = await newTag({
      name: "Food",
      folderId: folder.id,
      color: "#ff0000",
      icon: "heart",
      description: "Where to eat",
      style: { size: 1.4, width: 3, color: "#000000" },
    });
    expect(food).toMatchObject({
      name: "Food",
      folderId: folder.id,
      folderName: "Eating",
      icon: "heart",
      description: "Where to eat",
      // Colour and icon have their own fields; the default style keeps the rest.
      style: { size: 1.4, width: 3 },
      placeCount: 0,
    });
    cafes = await newTag({ name: "Cafes" });
    expect((await alice.post(`${API}/collections`, { name: "food", folderId: folder.id })).status).toBe(409);
    expect((await alice.post(`${API}/collections`, { name: "X", icon: "rocket" })).status).toBe(400);

    cafe = await newPlace({ name: "Corner Cafe", lat: -31.95, lon: 115.86, collectionIds: [food.id] });
    expect(cafe).toMatchObject({
      name: "Corner Cafe",
      source: "manual",
      lat: -31.95,
      lon: 115.86,
      collectionIds: [food.id],
    });
    park = await newPlace({ name: "Kings Park", notes: "Big park with a view", lat: -31.96, lon: 115.84 });
    expect(park.collectionIds).toEqual([myPlaces.id]);
    expect((await alice.post(`${API}/places`, { name: "Bad", lat: 200, lon: 0 })).status).toBe(400);
    expect((await alice.post(`${API}/places`, { name: "Bad", lat: 0, lon: 0, collectionIds: [v7()] })).status).toBe(
      400,
    );
  });

  it("lists, searches and filters places; visited places only on request", async () => {
    await env.ctx.pool.query(
      `INSERT INTO places (id, owner_id, updated_at, name, geom, source)
       SELECT $1, id, now(), 'Visited spot', ST_SetSRID(ST_MakePoint(115, -31), 4326), 'google-visit' FROM users WHERE username = 'alice'`,
      [v7()],
    );
    expect(names(await list())).toEqual(["Corner Cafe", "Kings Park"]);
    expect(names(await list("?source=google-visit"))).toEqual(["Visited spot"]);
    expect(names(await list("?q=VIEW"))).toEqual(["Kings Park"]);
    expect(names(await list(`?collection=${food.id}`))).toEqual(["Corner Cafe"]);
    expect(names(await list(`?folder=${folder.id}`))).toEqual(["Corner Cafe"]);
    expect(names(await list(`?collection=${myPlaces.id}`))).toEqual(["Kings Park"]);
    expect(names(await list("?collection=none"))).toEqual([]);
    expect(await list("?limit=1&offset=1")).toMatchObject({ total: 2, items: [{ name: "Kings Park" }] });
  });

  it("gives a place's full source record and source time", async () => {
    const id = v7();
    await env.ctx.pool.query(
      `INSERT INTO places (id, owner_id, updated_at, name, geom, source, details, source_ts)
       SELECT $1, id, now(), 'Imported spot', ST_SetSRID(ST_MakePoint(115.9, -31.9), 4326), 'google-saved',
              '{"date": "2021-03-04T05:06:07Z", "Comment": "keep me"}', '2021-03-04T05:06:07Z'
         FROM users WHERE username = 'alice'`,
      [id],
    );
    const detail = (await alice.get(`${API}/places/${id}`)).body as PlaceDetail;
    expect(detail).toMatchObject({
      name: "Imported spot",
      source: "google-saved",
      ts: Date.parse("2021-03-04T05:06:07Z"),
      details: { Comment: "keep me" },
    });
    const fc = (await alice.get(`${API}/places?place=${id}`)).body as GeoFeatureCollection;
    expect(fc.features[0]!.properties).toMatchObject({ ts: Date.parse("2021-03-04T05:06:07Z") });
    expect((await bob.get(`${API}/places/${id}`)).status).toBe(404);
    await alice.del(`${API}/places/${id}`);
  });

  it("edits, styles and moves places between collections in bulk", async () => {
    const edited = (await alice.patch(`${API}/places/${park.id}`, { name: "Kings Park WA", notes: null })).body;
    expect(edited).toMatchObject({ name: "Kings Park WA", notes: null });
    const both = [cafe.id, park.id];
    expect((await alice.post(`${API}/places/collections`, { placeIds: both, add: [cafes.id] })).body).toEqual({
      updated: 2,
      kept: 0,
    });
    // Already in it: nothing changes, nothing is touched.
    expect((await alice.post(`${API}/places/collections`, { placeIds: both, add: [cafes.id] })).body).toEqual({
      updated: 0,
      kept: 0,
    });
    await alice.post(`${API}/places/collections`, { placeIds: [cafe.id], remove: [food.id] });
    expect(names(await list(`?collection=${cafes.id}`))).toEqual(["Corner Cafe", "Kings Park WA"]);
    expect(names(await list(`?collection=${food.id}`))).toEqual([]);
    // keepInOne never takes a place out of its only collection: Corner Cafe is only in Cafes now,
    // Kings Park is in My places too.
    const out = await alice.post(`${API}/places/collections`, { placeIds: both, remove: [cafes.id], keepInOne: true });
    expect(out.body).toEqual({ updated: 1, kept: 1 });
    expect(names(await list(`?collection=${cafes.id}`))).toEqual(["Corner Cafe"]);
    await alice.post(`${API}/places/collections`, { placeIds: [park.id], add: [cafes.id] });

    const starred = (await alice.patch(`${API}/places/${cafe.id}`, { style: { icon: "star", size: 1.5 } })).body;
    expect(starred.style).toEqual({ icon: "star", size: 1.5 });
    expect((await alice.patch(`${API}/places/${cafe.id}`, { style: { icon: "rocket" } })).status).toBe(400);
    expect((await alice.patch(`${API}/places/${cafe.id}`, { style: null })).body.style).toBeNull();
    // Many at once, and back to following the collection.
    expect((await alice.post(`${API}/styles`, { places: both, style: { color: "#00ff00" } })).body).toEqual({
      updated: 2,
    });
    expect((await list(`?collection=${cafes.id}`)).items.map((p) => p.style)).toEqual([
      { color: "#00ff00" },
      { color: "#00ff00" },
    ]);
    await alice.post(`${API}/styles`, { places: both, style: null });
    expect((await list(`?collection=${cafes.id}`)).items.map((p) => p.style)).toEqual([null, null]);
  });

  it("serves a collection's GeoJSON with each point's own style", async () => {
    await alice.patch(`${API}/collections/${cafes.id}`, { icon: "flag", color: "#00ff00" });
    await alice.patch(`${API}/places/${cafe.id}`, { style: { color: "#0000ff" } });
    const fc = (await alice.get(`${API}/collections/${cafes.id}/geojson`)).body as GeoFeatureCollection;
    expect(fc.features.map((f) => f.properties)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "place", id: cafe.id, collectionIds: [cafes.id], styleColor: "#0000ff" }),
        expect.objectContaining({ kind: "place", id: park.id, createdAt: expect.any(Number) }),
      ]),
    );
    expect(fc.features.find((f) => f.id === park.id)!.properties.styleColor).toBeUndefined();
    const all = await collections();
    expect(all.collections.find((t) => t.id === cafes.id)).toMatchObject({
      icon: "flag",
      color: "#00ff00",
      placeCount: 2,
    });
    expect((await bob.get(`${API}/collections/${cafes.id}/geojson`)).status).toBe(404);
  });

  it("merges a collection into another, moving its places", async () => {
    const want = await newTag({ name: "Want to go" });
    const dup = await newTag({ name: "Default list(1)" });
    await alice.post(`${API}/places/collections`, { placeIds: [park.id], add: [dup.id] });

    const merged = (await alice.post(`${API}/collections/${dup.id}/merge`, { into: want.id })).body as Collection;
    expect(merged).toMatchObject({ id: want.id, placeCount: 1 });
    expect(names(await list(`?collection=${want.id}`))).toEqual(["Kings Park WA"]);
    expect((await alice.get(`${API}/places/list?collection=${dup.id}`)).body.items).toEqual([]);
    expect((await alice.patch(`${API}/collections/${dup.id}`, { name: "x" })).status).toBe(404);
    // My places can take others in, but can't be merged away or deleted.
    expect((await alice.post(`${API}/collections/${myPlaces.id}/merge`, { into: want.id })).status).toBe(409);
    expect((await alice.del(`${API}/collections/${myPlaces.id}`)).status).toBe(409);
  });

  it("deletes a collection (its places stay) and a folder (its collections stay, outside it)", async () => {
    expect((await alice.del(`${API}/collections/${cafes.id}`)).status).toBe(204);
    expect(names(await list())).toEqual(["Corner Cafe", "Kings Park WA"]);
    expect((await list()).items.every((p) => !p.collectionIds.includes(cafes.id))).toBe(true);

    expect((await alice.del(`${API}/folders/${folder.id}`)).status).toBe(204);
    const all = await collections();
    expect(all.folders.find((g) => g.id === folder.id)).toBeUndefined();
    expect(all.collections.find((t) => t.id === food.id)).toMatchObject({ folderId: null });
  });

  it("sends web edits to phones through /sync, with the icon and description", async () => {
    const before = ((await alice.get(`${API}/sync?since=0`)).body as SyncPullResult).cursor;
    await alice.patch(`${API}/places/${cafe.id}`, { name: "Corner Cafe & Bakery" });
    await alice.patch(`${API}/collections/${food.id}`, { icon: "star" });
    const after = (await alice.get(`${API}/sync?since=${before}`)).body as SyncPullResult;
    expect(after.changes.map((c) => [c.entity, (c.data as { name: string } | null)?.name])).toEqual([
      ["place", "Corner Cafe & Bakery"],
      ["collection", "Food"],
    ]);
    expect(after.changes[1]!.data).toMatchObject({ icon: "star", description: "Where to eat" });
    // A phone that doesn't know icons keeps the list's icon when it edits the list.
    const res = await alice.post(`${API}/sync`, {
      changes: [
        { entity: "collection", id: food.id, op: "upsert", updatedAt: Date.now() + 1000, data: { name: "Food!" } },
      ],
    });
    expect(res.body.results[0].status).toBe("applied");
    expect((await collections()).collections.find((t) => t.id === food.id)).toMatchObject({
      name: "Food!",
      icon: "star",
      description: "Where to eat",
    });
  });

  it("deletes places, and keeps everything to its owner", async () => {
    expect((await bob.patch(`${API}/places/${cafe.id}`, { name: "Mine" })).status).toBe(404);
    expect((await bob.del(`${API}/collections/${food.id}`)).status).toBe(404);
    expect((await bob.post(`${API}/places/collections`, { placeIds: [cafe.id], add: [food.id] })).status).toBe(400);
    expect((await bob.get(`${API}/places/list`)).body.items).toEqual([]);
    expect((await alice.del(`${API}/places/${cafe.id}`)).status).toBe(204);
    expect((await alice.del(`${API}/places/${cafe.id}`)).status).toBe(404);
    expect(names(await list())).toEqual(["Kings Park WA"]);
  });
});
