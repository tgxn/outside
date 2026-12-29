import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CLIENT_HEADER,
  type CreateDeviceResult,
  type ImportDto,
  type SyncPullResult,
  type Track,
} from "@outside/shared";
import { getImporter } from "@outside/importers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { enqueueImport } from "../src/jobs/queues";
import { resumeImports } from "../src/modules/imports/service";
import { keys } from "../src/redis";
import { startWorker } from "../src/worker";
import { setupTestEnv, type TestEnv, webAgent } from "./helpers";

const API = "/api/v1";
const FIXTURES = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../packages/importers/test/fixtures/google-records",
);
const IMPORTER_FIXTURES = path.resolve(FIXTURES, "..");
const TAG_A = "google:deviceTag:111111111";
const TAG_B = "google:deviceTag:-222222222";
const NO_TAG = "google:records";

let env: TestEnv;
let dataDir: string;
let worker: { stop: () => Promise<void> };
let alice: ReturnType<typeof webAgent>;
let bob: ReturnType<typeof webAgent>;
let device: CreateDeviceResult;

// form-data reduces `filename` to its basename; `filepath` keeps folders (superagent's types omit it).
const keepPath = (filepath: string) => ({ filepath }) as unknown as { filename: string };

async function upload(): Promise<ImportDto> {
  const res = await alice.agent
    .post(`${API}/imports`)
    .set(CLIENT_HEADER, "web")
    .attach("files", path.join(FIXTURES, "Records.json"), keepPath("Location History/Records.json"))
    .attach("files", path.join(FIXTURES, "Settings.json"), keepPath("Location History/Settings.json"));
  expect(res.status).toBe(201);
  return res.body as ImportDto;
}

async function waitFor(id: string, ok: (i: ImportDto) => boolean): Promise<ImportDto> {
  for (let i = 0; i < 200; i++) {
    const imp = (await alice.get(`${API}/imports/${id}`)).body as ImportDto;
    if (ok(imp)) return imp;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`import ${id} never reached the expected state`);
}

const countPoints = async (where: string, params: unknown[]) =>
  (await env.ctx.pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM points WHERE ${where}`, params)).rows[0]!.n;

beforeAll(async () => {
  dataDir = await mkdtemp(path.join(tmpdir(), "outside-imports-"));
  env = await setupTestEnv({ DATA_DIR: dataDir });
  worker = await startWorker(env.ctx);
  alice = webAgent(env.app);
  await alice.post(`${API}/auth/setup`, { username: "alice", password: "correct horse" });
  await alice.post(`${API}/users`, { username: "bob", password: "bobs password" });
  bob = webAgent(env.app);
  await bob.post(`${API}/auth/login`, { username: "bob", password: "bobs password" });
  device = (await alice.post(`${API}/devices`, { name: "Phone" })).body as CreateDeviceResult;
});

afterAll(async () => {
  await worker?.stop();
  await env?.close();
  await rm(dataDir, { recursive: true, force: true });
});

describe("imports", () => {
  let first: ImportDto;

  it("lists importers with how-to text (uploaders only)", async () => {
    const res = await alice.get(`${API}/importers`);
    expect(res.status).toBe(200);
    const g = (res.body.items as { id: string; howTo: { source: string } }[]).find((i) => i.id === "google-records");
    expect(g?.howTo.source).toContain("Google Takeout");
    expect((await bob.get(`${API}/importers`)).status).toBe(403);
  });

  it("uploads, analyses into sources, and reports unrecognised files", async () => {
    first = await upload();
    expect(first.files.map((f) => f.name)).toEqual(["Location History/Records.json", "Location History/Settings.json"]);
    expect(first.files[0]!.sha256).toMatch(/^[0-9a-f]{64}$/);
    const ready = await waitFor(first.id, (i) => i.status === "ready");
    expect(ready.sections).toHaveLength(1);
    const a = ready.sections[0]!.analysis!;
    expect(a.sources.map((s) => [s.key, s.label, s.points])).toEqual([
      [TAG_A, "Test Phone 1", 2],
      [TAG_B, "Google device -222222222", 2],
      [NO_TAG, "Google (no device)", 1],
    ]);
    expect(a.sources.every((s) => s.existingTrackId === null)).toBe(true);
  });

  it("runs: new tracks per source, skips, stats, and track stats refreshed", async () => {
    const res = await alice.post(`${API}/imports/${first.id}/run`, {
      sections: [
        {
          importerId: "google-records",
          mapping: { [TAG_A]: { kind: "new", name: "Old Pixel", sourceType: "import" }, [TAG_B]: { kind: "skip" } },
          options: {},
        },
      ],
    });
    expect(res.status).toBe(200);
    const done = await waitFor(first.id, (i) => i.status === "done");
    expect(done.stats).toMatchObject({ inserted: { points: 3 }, rejected: 1 });
    expect(done.stats!.createdTrackIds).toHaveLength(2);
    expect(await countPoints("import_id = $1", [first.id])).toBe(3);

    const tracks = (await alice.get(`${API}/tracks`)).body.items as Track[];
    const pixel = tracks.find((t) => t.originKey === TAG_A)!;
    expect(pixel).toMatchObject({ name: "Old Pixel", sourceType: "import", pointCount: 2 });
    expect(tracks.find((t) => t.originKey === NO_TAG)).toMatchObject({ name: "Google (no device)", pointCount: 1 });
    expect(tracks.find((t) => t.originKey === TAG_B)).toBeUndefined();
  });

  it("re-importing the same files finds the same tracks and reports duplicates", async () => {
    const again = await upload();
    expect(again.duplicateOf).toEqual([first.id]);
    const ready = await waitFor(again.id, (i) => i.status === "ready");
    const byKey = Object.fromEntries(ready.sections[0]!.analysis!.sources.map((s) => [s.key, s.existingTrackId]));
    expect(byKey[TAG_A]).toBeTruthy();
    expect(byKey[TAG_B]).toBeNull();

    await alice.post(`${API}/imports/${again.id}/run`, {
      sections: [{ importerId: "google-records", mapping: { [TAG_B]: { kind: "skip" } }, options: {} }],
    });
    const done = await waitFor(again.id, (i) => i.status === "done");
    expect(done.stats).toMatchObject({ inserted: {}, duplicates: { points: 3 }, createdTrackIds: [] });
  });

  it("applies the from/to filter", async () => {
    const imp = await upload();
    await waitFor(imp.id, (i) => i.status === "ready");
    await alice.post(`${API}/imports/${imp.id}/run`, {
      sections: [{ importerId: "google-records", mapping: {}, options: {} }],
      from: Date.parse("2021-03-01T00:00:30Z"),
    });
    const done = await waitFor(imp.id, (i) => i.status === "done");
    // TAG_B's two points are new (that source was skipped before); the rest are duplicates or filtered.
    expect(done.stats).toMatchObject({ inserted: { points: 2 }, duplicates: { points: 1 }, filtered: 2 });
  });

  it("undo removes the import's rows and the empty tracks it created; device tracks are untouched", async () => {
    const res = await alice.del(`${API}/imports/${first.id}/data`);
    expect(res.status).toBe(202);
    await waitFor(first.id, (i) => i.status === "undone");
    expect(await countPoints("import_id = $1", [first.id])).toBe(0);
    const tracks = (await alice.get(`${API}/tracks`)).body.items as Track[];
    expect(tracks.find((t) => t.originKey === TAG_A)).toBeUndefined();
    expect(tracks.find((t) => t.originKey === NO_TAG)).toBeUndefined();
    expect(tracks.find((t) => t.id === device.track.id)).toBeDefined();
    // A finished import can only be undone once.
    expect((await alice.del(`${API}/imports/${first.id}/data`)).status).toBe(409);
  });

  it("cancels an import that's waiting to run, and can try it again", async () => {
    const imp = await upload();
    await waitFor(imp.id, (i) => i.status === "ready");
    const res = await alice.post(`${API}/imports/${imp.id}/cancel`);
    expect(res.body.status).toBe("cancelled");
    expect((await alice.post(`${API}/imports/${imp.id}/run`, { sections: [] })).status).toBe(409);
    // Its files and analysis were kept: back to ready, as it was.
    const again = await alice.post(`${API}/imports/${imp.id}/retry`);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ status: "ready", error: null, stats: null });
    expect((again.body as ImportDto).sections[0]!.analysis!.sources).toHaveLength(3);
    expect((await alice.post(`${API}/imports/${imp.id}/retry`)).status).toBe(409); // not cancelled now
    expect((await alice.post(`${API}/imports/${imp.id}/cancel`)).body.status).toBe("cancelled");
  });

  it("cancelling a run removes what it had written; it can then be tried again or deleted", async () => {
    const imp = await upload();
    await waitFor(imp.id, (i) => i.status === "ready");
    const run = (mapping: Record<string, unknown>) =>
      alice.post(`${API}/imports/${imp.id}/run`, {
        sections: [{ importerId: "google-records", mapping, options: {} }],
      });

    // Cancel arrives once the importer has written everything (but before the run finishes).
    const importer = getImporter("google-records")!;
    const realRun = importer.run;
    importer.run = async (files, sink, rc) => {
      await realRun.call(importer, files, sink, rc);
      await env.ctx.redis.set(keys.importCancel(imp.id), "1");
      await new Promise((resolve) => rc.signal.addEventListener("abort", resolve));
      throw rc.signal.reason;
    };
    try {
      expect((await run({ [TAG_A]: { kind: "new", name: "Cancelled Pixel", sourceType: "import" } })).status).toBe(200);
      const cancelled = await waitFor(imp.id, (i) => i.status !== "running");
      expect(cancelled).toMatchObject({ status: "cancelled", stats: null, error: null, progress: null });
    } finally {
      importer.run = realRun;
    }
    expect(await countPoints("import_id = $1", [imp.id])).toBe(0);
    const tracks = (await alice.get(`${API}/tracks`)).body.items as Track[];
    expect(tracks.find((t) => t.name === "Cancelled Pixel")).toBeUndefined();
    expect(tracks.find((t) => t.originKey === NO_TAG)).toBeUndefined();

    // Try again with other choices: the last run's are offered, and this time it runs through.
    const ready = (await alice.post(`${API}/imports/${imp.id}/retry`)).body as ImportDto;
    expect(ready.status).toBe("ready");
    expect(ready.run?.sections[0]!.mapping[TAG_A]).toMatchObject({ name: "Cancelled Pixel" });
    await run({ [TAG_A]: { kind: "new", name: "Second Try", sourceType: "import" }, [TAG_B]: { kind: "skip" } });
    const done = await waitFor(imp.id, (i) => i.status === "done");
    expect(done.stats).toMatchObject({ inserted: { points: 3 } });

    // A run a restart cut short comes back (stalled job): it clears what it wrote and starts over.
    // Rebuild that state: the files a finished run removed, and the row as the run left it.
    const pixel = done.stats!.createdTrackIds;
    const stored = path.join(dataDir, "uploads", imp.id, "files", "Location History");
    await mkdir(stored, { recursive: true });
    for (const f of ["Records.json", "Settings.json"]) await copyFile(path.join(FIXTURES, f), path.join(stored, f));
    await env.ctx.pool.query(
      `UPDATE imports SET status = 'running', progress = '{"phase":"importing"}' WHERE id = $1`,
      [imp.id],
    );
    for (let i = 0; i < 100 && (await env.ctx.queues.imports.getJob(`run:${imp.id}`)); i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    await enqueueImport(env.ctx.queues, imp.id, "run");
    const rerun = await waitFor(imp.id, (i) => i.status === "done");
    expect(rerun.stats).toMatchObject({ inserted: { points: 3 } }); // not duplicates: the first go was removed
    expect(rerun.stats!.createdTrackIds.some((id) => pixel.includes(id))).toBe(false);

    // A done import holds data: undo first, then delete.
    expect((await alice.del(`${API}/imports/${imp.id}`)).status).toBe(409);
    // An undo whose job was lost (left "undoing" for good) is picked up again when a worker starts.
    await env.ctx.pool.query(`UPDATE imports SET progress = '{"phase":"undoing"}' WHERE id = $1`, [imp.id]);
    expect(await resumeImports(env.ctx)).toBeGreaterThanOrEqual(1);
    await waitFor(imp.id, (i) => i.status === "undone");
    expect((await alice.del(`${API}/imports/${imp.id}`)).status).toBe(204);
    expect((await alice.get(`${API}/imports/${imp.id}`)).status).toBe(404);
  });

  it("imports from the admin inbox, and refuses paths outside it", async () => {
    const inbox = path.join(dataDir, "inbox", "takeout");
    await mkdir(inbox, { recursive: true });
    await copyFile(path.join(FIXTURES, "Records.json"), path.join(inbox, "Records.json"));
    expect((await alice.get(`${API}/imports/inbox`)).body.items).toEqual([{ path: "takeout", size: 0, isDir: true }]);
    const res = await alice.post(`${API}/imports`, { inboxPath: "takeout" });
    expect(res.status).toBe(201);
    const ready = await waitFor(res.body.id as string, (i) => i.status === "ready");
    expect(ready.files[0]).toMatchObject({ name: "takeout/Records.json" });
    expect(ready.files[0]!.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(ready.sections[0]!.analysis!.sources).toHaveLength(3);

    expect((await alice.post(`${API}/imports`, { inboxPath: "../../etc/passwd" })).status).toBe(404);
    expect((await bob.post(`${API}/imports`, { inboxPath: "takeout" })).status).toBe(403);
  });

  it("only shows an import to its owner", async () => {
    expect((await bob.get(`${API}/imports/${first.id}`)).status).toBe(403); // no upload permission at all
    const list = (await alice.get(`${API}/imports`)).body.items as ImportDto[];
    expect(list.length).toBeGreaterThanOrEqual(5);
  });

  it("imports visits, trips, places and saved lists; undo soft-deletes synced places", async () => {
    const res = await alice.agent
      .post(`${API}/imports`)
      .set(CLIENT_HEADER, "web")
      .attach(
        "files",
        path.join(IMPORTER_FIXTURES, "google-semantic/Semantic Location History/2021/2021_MARCH.json"),
        keepPath("Semantic Location History/2021/2021_MARCH.json"),
      )
      .attach(
        "files",
        path.join(IMPORTER_FIXTURES, "google-semantic/Semantic Location History/2021/2021_APRIL.json"),
        keepPath("Semantic Location History/2021/2021_APRIL.json"),
      )
      .attach("files", path.join(IMPORTER_FIXTURES, "google-saved-lists/Tall Things.csv"))
      .attach("files", path.join(IMPORTER_FIXTURES, "google-saved-lists/Default list.csv"));
    expect(res.status).toBe(201);
    const ready = await waitFor(res.body.id as string, (i) => i.status === "ready");
    expect(ready.sections.map((s) => s.importerId)).toEqual(["google-semantic", "google-saved-lists"]);
    expect(ready.sections[0]!.analysis!.needsDefaultTrack).toBe(true);

    const before = (await alice.get(`${API}/sync?since=0`)).body as SyncPullResult;
    await alice.post(`${API}/imports/${ready.id}/run`, {
      sections: [
        {
          importerId: "google-semantic",
          mapping: {},
          defaultTarget: { kind: "existing", trackId: device.track.id },
          options: { places: true },
        },
        { importerId: "google-saved-lists", mapping: {}, options: {} },
      ],
    });
    const done = await waitFor(ready.id, (i) => i.status === "done");
    expect(done.stats).toMatchObject({ inserted: { segments: 5, places: 4 }, unresolved: 2, rejected: 1 });
    // The same pin in two lists is one place in two collections.
    expect(done.stats!.duplicates).toMatchObject({ places: 2 });

    const segs = await env.ctx.pool.query<{
      track_id: string;
      kind: string;
      mode: string | null;
      place: string | null;
    }>(
      `SELECT s.track_id, s.kind, s.mode, p.name AS place FROM segments s LEFT JOIN places p ON p.id = s.place_id
        WHERE s.import_id = $1 ORDER BY s.start_ts`,
      [ready.id],
    );
    expect(segs.rows.map((r) => [r.kind, r.mode, r.place])).toEqual([
      ["stay", null, "Test Cafe"],
      ["move", "in_train", null],
      ["stay", null, "Home"],
      ["move", "in_passenger_vehicle", null],
      ["stay", null, "Test Cafe"],
    ]);
    // Unattributed segments went to the chosen (device) track; tagged ones to the device's own track.
    expect(segs.rows.filter((r) => r.track_id === device.track.id)).toHaveLength(2);

    const after = (await alice.get(`${API}/sync?since=${before.cursor}`)).body as SyncPullResult;
    const pin = after.changes.find((c) => c.entity === "place" && (c.data as { name: string }).name === "Dropped pin");
    expect((pin!.data as { collectionIds: string[] }).collectionIds).toHaveLength(2);
    expect(
      after.changes
        .filter((c) => c.entity === "collection")
        .map((c) => (c.data as { name: string }).name)
        .sort(),
    ).toEqual(["Default list", "Tall Things"]);

    // Re-running is idempotent for segments.
    const again = await alice.agent
      .post(`${API}/imports`)
      .set(CLIENT_HEADER, "web")
      .attach(
        "files",
        path.join(IMPORTER_FIXTURES, "google-semantic/Semantic Location History/2021/2021_MARCH.json"),
        keepPath("Semantic Location History/2021/2021_MARCH.json"),
      );
    await waitFor(again.body.id as string, (i) => i.status === "ready");
    await alice.post(`${API}/imports/${again.body.id as string}/run`, {
      sections: [{ importerId: "google-semantic", mapping: {}, options: { places: true } }],
    });
    const second = await waitFor(again.body.id as string, (i) => i.status === "done");
    expect(second.stats).toMatchObject({ inserted: {}, duplicates: { segments: 2, places: 1 } });

    await alice.del(`${API}/imports/${ready.id}/data`);
    await waitFor(ready.id, (i) => i.status === "undone");
    const undone = (await alice.get(`${API}/sync?since=${after.cursor}`)).body as SyncPullResult;
    expect(
      undone.changes
        .filter((c) => c.deletedAt !== null)
        .map((c) => c.entity)
        .sort(),
    ).toEqual(["collection", "collection", "folder", "place", "place", "place", "place"]);
    expect(
      (await env.ctx.pool.query("SELECT count(*)::int AS n FROM segments WHERE import_id = $1", [ready.id])).rows[0]!.n,
    ).toBe(0);
  });

  it("groups sources into one track (shared across sections) and remembers each source", async () => {
    // Fresh owner so earlier tests' track_origins don't interfere.
    await alice.post(`${API}/users`, { username: "carol", password: "carols password", canUpload: true });
    const carol = webAgent(env.app);
    await carol.post(`${API}/auth/login`, { username: "carol", password: "carols password" });
    const send = async () => {
      const res = await carol.agent
        .post(`${API}/imports`)
        .set(CLIENT_HEADER, "web")
        .attach("files", path.join(FIXTURES, "Records.json"), keepPath("Records.json"))
        .attach("files", path.join(FIXTURES, "Settings.json"), keepPath("Settings.json"));
      return res.body as ImportDto;
    };
    const wait = async (id: string, status: string) => {
      for (let i = 0; i < 200; i++) {
        const imp = (await carol.get(`${API}/imports/${id}`)).body as ImportDto;
        if (imp.status === status) return imp;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error("timeout");
    };
    const first = await send();
    const ready = await wait(first.id, "ready");
    const a = ready.sections[0]!.analysis!;
    expect(a.groups).toEqual([{ id: "g1", label: "Test Phone 1" }]);
    const group = { kind: "new", name: "Me", sourceType: "phone", group: "g1" };
    await carol.post(`${API}/imports/${first.id}/run`, {
      sections: [
        {
          importerId: "google-records",
          mapping: Object.fromEntries(a.sources.map((s) => [s.key, group])),
          options: {},
        },
      ],
    });
    const done = await wait(first.id, "done");
    // 111 and -222 both have a point at 00:01:00: one track, so the second is a duplicate.
    expect(done.stats).toMatchObject({ inserted: { points: 4 }, duplicates: { points: 1 } });
    expect(done.stats!.createdTrackIds).toHaveLength(1);
    const trackId = done.stats!.createdTrackIds[0]!;
    const src = await env.ctx.pool.query<{ s: string; n: number }>(
      "SELECT extra->>'source' AS s, count(*)::int AS n FROM points WHERE track_id = $1 GROUP BY 1 ORDER BY 1",
      [trackId],
    );
    expect(Object.fromEntries(src.rows.map((r) => [r.s, r.n]))).toEqual({ [TAG_A]: 2, [TAG_B]: 1, [NO_TAG]: 1 });
    const origins = await env.ctx.pool.query("SELECT origin_key FROM track_origins WHERE track_id = $1", [trackId]);
    expect(origins.rowCount).toBe(3);

    // A re-import without any mapping lands every source on the same track again.
    const again = await send();
    const ready2 = await wait(again.id, "ready");
    expect(new Set(ready2.sections[0]!.analysis!.sources.map((s) => s.existingTrackId))).toEqual(new Set([trackId]));
    await carol.post(`${API}/imports/${again.id}/run`, {
      sections: [{ importerId: "google-records", mapping: {}, options: {} }],
    });
    const done2 = await wait(again.id, "done");
    expect(done2.stats).toMatchObject({ inserted: {}, createdTrackIds: [] });
  });

  it("attaches visits without a device to the track recording at the time", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "attach-"));
    await writeFile(
      path.join(dir, "Records.json"),
      JSON.stringify({
        locations: [
          { latitudeE7: -338788000, longitudeE7: 1512193000, deviceTag: 777, timestamp: "2021-04-01T00:30:00Z" },
        ],
      }),
    );
    const res = await alice.agent
      .post(`${API}/imports`)
      .set(CLIENT_HEADER, "web")
      .attach("files", path.join(dir, "Records.json"))
      .attach(
        "files",
        path.join(IMPORTER_FIXTURES, "google-semantic/Semantic Location History/2021/2021_APRIL.json"),
        keepPath("Semantic Location History/2021/2021_APRIL.json"),
      );
    const ready = await waitFor(res.body.id as string, (i) => i.status === "ready");
    await alice.post(`${API}/imports/${ready.id}/run`, {
      sections: [
        { importerId: "google-records", mapping: {}, options: {} },
        { importerId: "google-semantic", mapping: {}, defaultTarget: { kind: "skip" }, options: { places: true } },
      ],
    });
    const done = await waitFor(ready.id, (i) => i.status === "done");
    const track = (
      await env.ctx.pool.query<{ track_id: string }>(
        "SELECT track_id FROM track_origins WHERE origin_key = 'google:deviceTag:777'",
      )
    ).rows[0]!.track_id;
    const segs = await env.ctx.pool.query<{ kind: string }>(
      "SELECT kind FROM segments WHERE import_id = $1 AND track_id = $2",
      [ready.id, track],
    );
    // The home stay (00:00–08:00) overlaps the 00:30 point; the 08:00 drive is too far away and is skipped.
    expect(segs.rows.map((r) => r.kind)).toEqual(["stay"]);
    expect(done.stats!.unresolved).toBe(1);
  });

  it("never creates a track for records without a device (ADR 0016)", async () => {
    const res = await alice.agent
      .post(`${API}/imports`)
      .set(CLIENT_HEADER, "web")
      .attach(
        "files",
        path.join(IMPORTER_FIXTURES, "google-semantic/Semantic Location History/2021/2021_APRIL.json"),
        keepPath("Semantic Location History/2021/2021_APRIL.json"),
      );
    const ready = await waitFor(res.body.id as string, (i) => i.status === "ready");
    const run = await alice.post(`${API}/imports/${ready.id}/run`, {
      sections: [
        {
          importerId: "google-semantic",
          mapping: {},
          defaultTarget: { kind: "new", name: "Google Timeline", sourceType: "import" },
          options: {},
        },
      ],
    });
    expect(run.status).toBe(400);
    // Other malformed run requests are refused too, before anything is queued.
    const bad: object[] = [
      {},
      { sections: "all" },
      { sections: [{ importerId: "google-semantic", mapping: { a: { kind: "merge" } }, options: {} }] },
      {
        sections: [{ importerId: "google-semantic", mapping: { a: { kind: "existing", trackId: "x" } }, options: {} }],
      },
      { sections: [{ importerId: "google-semantic", mapping: {}, options: { nested: {} } }] },
      { sections: [], from: 1.5 },
    ];
    for (const body of bad) expect((await alice.post(`${API}/imports/${ready.id}/run`, body)).status).toBe(400);
    await alice.post(`${API}/imports/${ready.id}/cancel`);
  });

  it("keeps a source key named __proto__ as a plain key, not the request object's prototype", async () => {
    const res = await alice.agent
      .post(`${API}/imports`)
      .set(CLIENT_HEADER, "web")
      .attach(
        "files",
        path.join(IMPORTER_FIXTURES, "google-semantic/Semantic Location History/2021/2021_APRIL.json"),
        keepPath("Semantic Location History/2021/2021_APRIL.json"),
      );
    const ready = await waitFor(res.body.id as string, (i) => i.status === "ready");
    // JSON.parse makes "__proto__" an own key, as a hostile client's JSON body would.
    const sections = JSON.parse(
      '[{"importerId":"google-semantic","mapping":{"__proto__":{"kind":"skip"}},"options":{"__proto__":true},"defaultTarget":{"kind":"skip"}}]',
    ) as object[];
    const run = await alice.post(`${API}/imports/${ready.id}/run`, { sections });
    expect(run.status).toBe(200);
    const stored = (run.body as ImportDto).run!.sections[0]!;
    expect(Object.keys(stored.mapping)).toEqual(["__proto__"]);
    expect(Object.keys(stored.options)).toEqual(["__proto__"]);
    await waitFor(ready.id, (i) => i.status !== "running");
  });
});
