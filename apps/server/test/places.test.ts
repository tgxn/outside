// Places & lists management (docs/16-maps-and-library.md#places--lists).
import type {
  GeoFeatureCollection,
  LibraryResponse,
  LibraryTag,
  LibraryTagGroup,
  MapDetail,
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
const newTag = (b: object) => alice.post(`${API}/tags`, b).then((r) => r.body as LibraryTag);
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

describe("places & lists", () => {
  let group: LibraryTagGroup;
  let food: LibraryTag;
  let cafes: LibraryTag;
  let cafe: PlaceRow;
  let park: PlaceRow;

  it("creates lists, groups and places", async () => {
    group = (await alice.post(`${API}/tag-groups`, { name: "Eating" })).body as LibraryTagGroup;
    food = await newTag({ name: "Food", groupId: group.id, color: "#ff0000", icon: "heart" });
    expect(food).toMatchObject({ name: "Food", groupId: group.id, groupName: "Eating", icon: "heart", placeCount: 0 });
    cafes = await newTag({ name: "Cafes" });
    expect((await alice.post(`${API}/tags`, { name: "food", groupId: group.id })).status).toBe(409);
    expect((await alice.post(`${API}/tags`, { name: "X", icon: "rocket" })).status).toBe(400);

    cafe = await newPlace({ name: "Corner Cafe", lat: -31.95, lon: 115.86, tagIds: [food.id] });
    expect(cafe).toMatchObject({ name: "Corner Cafe", source: "manual", lat: -31.95, lon: 115.86, tagIds: [food.id] });
    park = await newPlace({ name: "Kings Park", notes: "Big park with a view", lat: -31.96, lon: 115.84 });
    expect((await alice.post(`${API}/places`, { name: "Bad", lat: 200, lon: 0 })).status).toBe(400);
    expect((await alice.post(`${API}/places`, { name: "Bad", lat: 0, lon: 0, tagIds: [v7()] })).status).toBe(400);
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
    expect(names(await list(`?tag=${food.id}`))).toEqual(["Corner Cafe"]);
    expect(names(await list(`?tagGroup=${group.id}`))).toEqual(["Corner Cafe"]);
    expect(names(await list("?tag=none"))).toEqual(["Kings Park"]);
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
    expect(fc.features[0]!.properties).toMatchObject({ savedTs: Date.parse("2021-03-04T05:06:07Z") });
    expect((await bob.get(`${API}/places/${id}`)).status).toBe(404);
    await alice.del(`${API}/places/${id}`);
  });

  it("edits and moves places between lists in bulk", async () => {
    const edited = (await alice.patch(`${API}/places/${park.id}`, { name: "Kings Park WA", notes: null })).body;
    expect(edited).toMatchObject({ name: "Kings Park WA", notes: null });
    const both = [cafe.id, park.id];
    expect((await alice.post(`${API}/places/tags`, { placeIds: both, add: [cafes.id] })).body).toEqual({ updated: 2 });
    // Already in it: nothing changes, nothing is touched.
    expect((await alice.post(`${API}/places/tags`, { placeIds: both, add: [cafes.id] })).body).toEqual({ updated: 0 });
    await alice.post(`${API}/places/tags`, { placeIds: [cafe.id], remove: [food.id] });
    expect(names(await list(`?tag=${cafes.id}`))).toEqual(["Corner Cafe", "Kings Park WA"]);
    expect(names(await list(`?tag=${food.id}`))).toEqual([]);
  });

  it("shows list icons and place ids on the map's GeoJSON", async () => {
    await alice.patch(`${API}/tags/${cafes.id}`, { icon: "flag", color: "#00ff00" });
    const fc = (await alice.get(`${API}/places?tag=${cafes.id}`)).body as GeoFeatureCollection;
    expect(fc.features.map((f) => f.properties)).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: cafe.id, tagIds: [cafes.id], icon: "flag" })]),
    );
    const lib = (await alice.get(`${API}/library`)).body as LibraryResponse;
    expect(lib.tags.find((t) => t.id === cafes.id)).toMatchObject({ icon: "flag", color: "#00ff00", placeCount: 2 });
  });

  it("merges a list into another, moving its places and map items", async () => {
    const want = await newTag({ name: "Want to go" });
    const dup = await newTag({ name: "Default list(1)" });
    await alice.post(`${API}/places/tags`, { placeIds: [park.id], add: [dup.id] });
    const map = (await alice.post(`${API}/maps`, { name: "Trip" })).body as MapDetail;
    await alice.post(`${API}/maps/${map.id}/items`, { kind: "tag", refId: dup.id });

    const merged = (await alice.post(`${API}/tags/${dup.id}/merge`, { into: want.id })).body as LibraryTag;
    expect(merged).toMatchObject({ id: want.id, placeCount: 1 });
    expect(names(await list(`?tag=${want.id}`))).toEqual(["Kings Park WA"]);
    expect((await alice.get(`${API}/places/list?tag=${dup.id}`)).body.items).toEqual([]);
    const items = ((await alice.get(`${API}/maps/${map.id}`)).body as MapDetail).items;
    expect(items.map((i) => [i.kind, i.refId])).toEqual([["tag", want.id]]);
    expect((await alice.patch(`${API}/tags/${dup.id}`, { name: "x" })).status).toBe(404);
  });

  it("deletes a list (its places stay) and a group (its lists stay, ungrouped)", async () => {
    expect((await alice.del(`${API}/tags/${cafes.id}`)).status).toBe(204);
    expect(names(await list())).toEqual(["Corner Cafe", "Kings Park WA"]);
    expect((await list()).items.every((p) => !p.tagIds.includes(cafes.id))).toBe(true);

    expect((await alice.del(`${API}/tag-groups/${group.id}`)).status).toBe(204);
    const lib = (await alice.get(`${API}/library`)).body as LibraryResponse;
    expect(lib.tagGroups.find((g) => g.id === group.id)).toBeUndefined();
    expect(lib.tags.find((t) => t.id === food.id)).toMatchObject({ groupId: null });
  });

  it("sends web edits to phones through /sync, with the icon", async () => {
    const before = ((await alice.get(`${API}/sync?since=0`)).body as SyncPullResult).cursor;
    await alice.patch(`${API}/places/${cafe.id}`, { name: "Corner Cafe & Bakery" });
    await alice.patch(`${API}/tags/${food.id}`, { icon: "star" });
    const after = (await alice.get(`${API}/sync?since=${before}`)).body as SyncPullResult;
    expect(after.changes.map((c) => [c.entity, (c.data as { name: string } | null)?.name])).toEqual([
      ["place", "Corner Cafe & Bakery"],
      ["tag", "Food"],
    ]);
    expect(after.changes[1]!.data).toMatchObject({ icon: "star" });
    // A phone that doesn't know icons keeps the list's icon when it edits the list.
    const res = await alice.post(`${API}/sync`, {
      changes: [{ entity: "tag", id: food.id, op: "upsert", updatedAt: Date.now() + 1000, data: { name: "Food!" } }],
    });
    expect(res.body.results[0].status).toBe("applied");
    expect((await alice.get(`${API}/library`)).body.tags.find((t: LibraryTag) => t.id === food.id)).toMatchObject({
      name: "Food!",
      icon: "star",
    });
  });

  it("deletes places, and keeps everything to its owner", async () => {
    expect((await bob.patch(`${API}/places/${cafe.id}`, { name: "Mine" })).status).toBe(404);
    expect((await bob.del(`${API}/tags/${food.id}`)).status).toBe(404);
    expect((await bob.post(`${API}/places/tags`, { placeIds: [cafe.id], add: [food.id] })).status).toBe(400);
    expect((await bob.get(`${API}/places/list`)).body.items).toEqual([]);
    expect((await alice.del(`${API}/places/${cafe.id}`)).status).toBe(204);
    expect((await alice.del(`${API}/places/${cafe.id}`)).status).toBe(404);
    expect(names(await list())).toEqual(["Kings Park WA"]);
  });
});
