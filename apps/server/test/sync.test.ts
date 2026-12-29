import type { CreateDeviceResult, PairResult, SyncPullResult, SyncPushResult } from "@outside/shared";
import request from "supertest";
import { v7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestEnv, type TestEnv, webAgent } from "./helpers";

const API = "/api/v1";
const T = Date.UTC(2026, 11, 1, 9, 0, 0);
const point = (lon: number, lat: number) => ({ type: "Point" as const, coordinates: [lon, lat] as [number, number] });

let env: TestEnv;
let alice: ReturnType<typeof webAgent>;
let bob: ReturnType<typeof webAgent>;
let phone: PairResult;

const ids = { folder: v7(), collection: v7(), place: v7(), note: v7() };
let myPlaces = "";

const push = (agent: ReturnType<typeof webAgent>, changes: object[]) =>
  agent.post(`${API}/sync`, { changes }).then((r) => r.body as SyncPushResult);
const pull = (agent: ReturnType<typeof webAgent>, since = 0) =>
  agent.get(`${API}/sync?since=${since}`).then((r) => r.body as SyncPullResult);

beforeAll(async () => {
  env = await setupTestEnv();
  alice = webAgent(env.app);
  await alice.post(`${API}/auth/setup`, { username: "alice", password: "correct horse" });
  await alice.post(`${API}/users`, { username: "bob", password: "bobs password" });
  bob = webAgent(env.app);
  await bob.post(`${API}/auth/login`, { username: "bob", password: "bobs password" });
  const dev = (await alice.post(`${API}/devices`, { name: "Phone" })).body as CreateDeviceResult;
  phone = (await request(env.app).post(`${API}/devices/pair`).send({ code: dev.pairing.code })).body as PairResult;
});
afterAll(async () => {
  await env?.close();
});

describe("sync", () => {
  it("applies a batch of creates in order (references resolve within the batch)", async () => {
    const res = await push(alice, [
      { entity: "folder", id: ids.folder, op: "upsert", updatedAt: T, data: { name: "Food" } },
      {
        entity: "collection",
        id: ids.collection,
        op: "upsert",
        updatedAt: T,
        data: { name: "cafe", folderId: ids.folder },
      },
      {
        entity: "place",
        id: ids.place,
        op: "upsert",
        updatedAt: T,
        data: { name: "Home", geom: point(151.2, -33.87), collectionIds: [ids.collection] },
      },
      {
        entity: "note",
        id: ids.note,
        op: "upsert",
        updatedAt: T,
        // A 0.4.12 phone still sends the note's place: it's ignored.
        data: { ts: T - 60_000, geom: point(151.21, -33.86), title: "Coffee", placeId: ids.place },
      },
    ]);
    expect(res.results.map((r) => r.status)).toEqual(["applied", "applied", "applied", "applied"]);
  });

  it("pulls everything in seq order with a cursor", async () => {
    const all = await pull(alice);
    // Everyone's "My places" collection comes first: it was made with the account.
    expect(all.changes.map((c) => c.entity)).toEqual(["collection", "folder", "collection", "place", "note"]);
    expect(all.changes[0]!.data).toMatchObject({ name: "My places", system: "my-places" });
    myPlaces = all.changes[0]!.id;
    expect(all.hasMore).toBe(false);
    const place = all.changes.find((c) => c.entity === "place")!;
    expect(place.data).toMatchObject({
      name: "Home",
      geom: point(151.2, -33.87),
      radiusM: 75,
      collectionIds: [ids.collection],
    });
    // A new note that names no collection goes into My places.
    const note = all.changes.find((c) => c.entity === "note")!;
    expect(note.data).toMatchObject({ ts: T - 60_000, title: "Coffee", collectionIds: [myPlaces] });
    expect(note.data).not.toHaveProperty("placeId");
    expect((await pull(alice, all.cursor)).changes).toEqual([]);
  });

  it("last write wins by client edit time", async () => {
    const older = await push(alice, [
      { entity: "place", id: ids.place, op: "upsert", updatedAt: T - 1, data: { name: "Old", geom: point(1, 1) } },
    ]);
    expect(older.results[0]).toMatchObject({ status: "stale", server: { data: { name: "Home" } } });

    const before = (await pull(alice)).cursor;
    const newer = await push(alice, [
      {
        entity: "place",
        id: ids.place,
        op: "upsert",
        updatedAt: T + 1000,
        data: { name: "Home 2", geom: point(151.2, -33.87) },
      },
    ]);
    expect(newer.results[0]!.status).toBe("applied");
    const delta = await pull(alice, before);
    expect(delta.changes.map((c) => [c.id, (c.data as { name: string }).name])).toEqual([[ids.place, "Home 2"]]);
  });

  it("deletes are soft and visible to other devices", async () => {
    const res = await push(alice, [{ entity: "note", id: ids.note, op: "delete", updatedAt: T + 2000 }]);
    expect(res.results[0]!.status).toBe("applied");
    const note = (await pull(alice)).changes.find((c) => c.id === ids.note)!;
    expect(note).toMatchObject({ deletedAt: T + 2000, data: null });
  });

  it("a device token syncs as its user", async () => {
    const res = await request(env.app).get(`${API}/sync?since=0`).set("Authorization", `Bearer ${phone.token}`);
    expect(res.status).toBe(200);
    expect((res.body as SyncPullResult).changes.length).toBe(5);
  });

  it("rejects bad changes individually", async () => {
    const res = await push(alice, [
      { entity: "place", id: v7(), op: "upsert", updatedAt: T, data: { name: "", geom: point(0, 0) } },
      { entity: "collection", id: v7(), op: "upsert", updatedAt: Date.now() + 3 * 86_400_000, data: { name: "x" } },
      { entity: "folder", id: v7(), op: "upsert", updatedAt: T, data: { name: "Fine" } },
    ]);
    expect(res.results.map((r) => [r.status, r.reason])).toEqual([
      ["rejected", "invalid"],
      ["rejected", "updated_at_future"],
      ["applied", undefined],
    ]);
  });

  it("leaves what only the web edits alone, and keeps a phone's empty list on update", async () => {
    await alice.patch(`${API}/collections/${ids.collection}`, { description: "Good coffee", style: { size: 1.5 } });
    await alice.patch(`${API}/places/${ids.place}`, { style: { color: "#123456" } });
    // The phone's edits must be newer than the web's. Those are stamped by Postgres's now() and read back rounded
    // to the millisecond, so this test's own Date.now() can tie with them, and a tie is stale. A second clear.
    const later = Date.now() + 1000;
    const res = await push(alice, [
      {
        entity: "collection",
        id: ids.collection,
        op: "upsert",
        updatedAt: later,
        data: { name: "Cafés", folderId: ids.folder },
      },
      {
        entity: "place",
        id: ids.place,
        op: "upsert",
        updatedAt: later,
        data: { name: "Home 3", geom: point(151.2, -33.87), collectionIds: [] },
      },
    ]);
    expect(res.results.map((r) => r.status)).toEqual(["applied", "applied"]);
    const rows = (await pull(alice)).changes;
    expect(rows.find((c) => c.id === ids.collection)!.data).toMatchObject({
      name: "Cafés",
      description: "Good coffee",
      style: { size: 1.5 },
    });
    // The place keeps its style, and an existing place emptied on the phone stays empty.
    expect(rows.find((c) => c.id === ids.place)!.data).toMatchObject({
      name: "Home 3",
      style: { color: "#123456" },
      collectionIds: [],
    });
  });

  it("an update that leaves fields out keeps them, and never changes where a place came from", async () => {
    const place = v7();
    const note = v7();
    await push(alice, [
      {
        entity: "place",
        id: place,
        op: "upsert",
        updatedAt: T,
        data: {
          name: "Saved café",
          geom: point(151.3, -33.8),
          source: "google-saved",
          externalIds: { cid: "123" },
          collectionIds: [ids.collection],
        },
      },
      {
        entity: "note",
        id: note,
        op: "upsert",
        updatedAt: T,
        data: {
          ts: T,
          geom: point(151.3, -33.8),
          title: "Flat white",
          collectionIds: [ids.collection],
        },
      },
    ]);
    // What the phone's editors send: only the fields they show, and source "manual".
    const res = await push(alice, [
      {
        entity: "place",
        id: place,
        op: "upsert",
        updatedAt: T + 1,
        data: { name: "Best café", notes: "Go early", geom: point(151.3, -33.8), radiusM: 50, source: "manual" },
      },
      {
        entity: "note",
        id: note,
        op: "upsert",
        updatedAt: T + 1,
        data: { ts: T, geom: point(151.3, -33.8), title: "Long black", body: null },
      },
    ]);
    expect(res.results.map((r) => r.status)).toEqual(["applied", "applied"]);
    const rows = (await pull(alice)).changes;
    expect(rows.find((c) => c.id === place)!.data).toMatchObject({
      name: "Best café",
      notes: "Go early",
      radiusM: 50,
      source: "google-saved",
      externalIds: { cid: "123" },
      collectionIds: [ids.collection],
    });
    expect(rows.find((c) => c.id === note)!.data).toMatchObject({
      title: "Long black",
      collectionIds: [ids.collection],
    });

    // Sent explicitly, they still apply.
    await push(alice, [
      {
        entity: "note",
        id: note,
        op: "upsert",
        updatedAt: T + 2,
        data: { ts: T, geom: point(151.3, -33.8), title: "Long black", collectionIds: [] },
      },
    ]);
    expect((await pull(alice)).changes.find((c) => c.id === note)!.data).toMatchObject({ collectionIds: [] });
  });

  it("keeps users apart", async () => {
    // Bob only has his own My places.
    expect((await pull(bob)).changes.map((c) => [c.entity, (c.data as { system?: string }).system])).toEqual([
      ["collection", "my-places"],
    ]);
    // Bob can't overwrite Alice's row, nor put his collection in her folder.
    const res = await push(bob, [
      { entity: "place", id: ids.place, op: "upsert", updatedAt: T + 9999, data: { name: "Mine", geom: point(0, 0) } },
      { entity: "collection", id: v7(), op: "upsert", updatedAt: T, data: { name: "Mine", folderId: ids.folder } },
    ]);
    expect(res.results.map((r) => r.reason)).toEqual(["not_found", "reference"]);
  });
});
