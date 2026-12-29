import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { checkIngestPoint } from "@outside/shared/validators";
import { describe, expect, it } from "vitest";
import { outsideTrack, SensorCollector } from "../src/outside-track";
import { planSections } from "../src/registry";
import type { ImportFile } from "../src/types";
import { jsonMembers } from "../src/util/json";
import { ctx, fixtureFiles, MemorySink } from "./helpers";

const KEY = "outside:track:01930000-0000-7000-8000-000000000001";

async function tempFile(name: string, content: string | Buffer): Promise<ImportFile> {
  const dir = await mkdtemp(path.join(tmpdir(), "outside-track-"));
  const absPath = path.join(dir, name);
  await writeFile(absPath, content);
  return { relPath: name, absPath, size: Buffer.byteLength(content) };
}

describe("jsonMembers", () => {
  it("streams top-level members in order: scalars and objects whole, arrays element by element", async () => {
    const f = await tempFile(
      "x.json",
      '{"a":1,"b":{"c":[1,2]},"d":[{"e":1},[2],"s",null],"empty":[],"t":true,"n":null}',
    );
    const out = [];
    for await (const m of jsonMembers(f)) out.push(m);
    expect(out).toEqual([
      { key: "a", value: 1, item: false },
      { key: "b", value: { c: [1, 2] }, item: false },
      { key: "d", value: { e: 1 }, item: true },
      { key: "d", value: [2], item: true },
      { key: "d", value: "s", item: true },
      { key: "d", value: null, item: true },
      { key: "t", value: true, item: false },
      { key: "n", value: null, item: false },
    ]);
  });
});

describe("outside-track", () => {
  it("is detected, plain or gzipped, and only from its own header", async () => {
    const files = await fixtureFiles("outside-track");
    expect((await planSections(files)).sections.map((s) => s.importerId)).toEqual(["outside-track"]);
    const gz = await tempFile("track.json.gz", gzipSync(await readFile(files[0]!.absPath)));
    expect((await planSections([gz])).sections.map((s) => s.importerId)).toEqual(["outside-track"]);
    const other = await tempFile("other.json", '{"name":"outside-track","format":"outside-track"}');
    expect((await planSections([other])).unknown).toHaveLength(1);
  });

  it("analyses one source per track with its counts and range", async () => {
    const a = await outsideTrack.analyse(await fixtureFiles("outside-track"), ctx());
    expect(a.sources).toHaveLength(1);
    expect(a.sources[0]).toMatchObject({
      key: KEY,
      label: "Test Phone",
      suggestedSourceType: "phone",
      points: 3,
      segments: 2,
      activities: 1,
      from: 1704067200000,
      to: 1704067380000,
    });
    expect(a.counts).toMatchObject({ points: 3, segments: 2, activities: 1, skipped: 1 });
    expect(a.warnings.join(" ")).toContain("2 manual corrections");
  });

  it("runs: settings first, then every record, keeping each point's fields", async () => {
    const sink = new MemorySink();
    await outsideTrack.run(await fixtureFiles("outside-track"), sink, ctx());
    expect(sink.calls_[0]).toBe("settings");
    expect(sink.settings_.get(KEY)).toEqual({
      color: "#2f9e44",
      icon: null,
      processing: { preset: "phone-good", stages: [{ id: "accuracy", enabled: false, params: {} }] },
      origins: ["google:deviceTag:1", "google:deviceTag:2"],
      // The second one ends before it starts.
      overrides: [{ fromTs: 1704067260000, toTs: 1704067270000, action: "exclude", note: "bad fix" }],
    });
    const pts = sink.points_.get(KEY)!;
    expect(pts).toEqual([
      {
        ts: 1704067200000,
        lat: -31.95,
        lon: 115.86,
        acc: 5,
        src: "gps",
        batt: 80,
        chg: false,
        net: "wifi",
        act: "still",
        actConf: 90,
        extra: { source: "google:deviceTag:1" },
      },
      { ts: 1704067260000, lat: -31.9505, lon: 115.8605, acc: 8, alt: 12.5, spd: 1.2, brg: 135 },
      // An unknown source is dropped, not the point; extra is kept whole.
      { ts: 1704067380000, lat: -31.951, lon: 115.861, extra: { source: "google:deviceTag:2", note: null } },
    ]);
    for (const p of pts) expect(checkIngestPoint(p).ok).toBe(true);
    // Older files keep heart rate on the points; it becomes the workout's series.
    expect(sink.health_).toEqual([
      {
        key: KEY,
        r: {
          metric: "hr",
          externalId: "strava:42",
          startTs: 1704067260000,
          endTs: 1704067260000,
          offsetsMs: [0],
          values: [110],
        },
      },
    ]);
    expect(sink.rejected_.map((r) => r.reason).sort()).toEqual(["bad_override", "no_position"]);
    expect(sink.activities).toEqual([
      {
        key: KEY,
        a: {
          externalId: "strava:42",
          name: "Morning Walk",
          sport: "walk",
          startTs: 1704067200000,
          endTs: 1704067380000,
          distanceM: 120.5,
          durationS: 180,
          movingS: 170,
          elevationGainM: null,
          stats: { hrAvg: 101 },
          sourceFile: "42.fit",
        },
      },
    ]);
    expect(sink.segments_.map((s) => [s.key, s.seg.kind, s.seg.mode])).toEqual([
      [KEY, "stay", null],
      [KEY, "move", "walking"],
    ]);
    expect(sink.segments_[0]!.seg.place).toEqual({
      name: "Cafe",
      notes: null,
      lat: -31.95,
      lon: 115.86,
      radiusM: 75,
      source: "google-visit",
      externalIds: { googlePlaceId: "ChIJtest" },
      details: { semanticType: "TYPE_UNKNOWN" },
      ts: null,
      style: null,
    });
    expect(sink.segments_[1]!.seg.geom).toEqual({
      type: "LineString",
      coordinates: [
        [115.86, -31.95],
        [115.861, -31.951],
      ],
    });
  });

  it("reads phone readings and health records", async () => {
    const hr = { metric: "hr", externalId: "strava:42", origin: "fit:garmin:1", startTs: 5000, endTs: 6000 };
    const f = await tempFile(
      "readings.json",
      JSON.stringify({
        format: "outside-track",
        version: 1,
        track: { id: "t1", name: "Phone" },
        health: [
          { ...hr, value: null, offsetsMs: [0, 1000], values: [90, 95] },
          { ...hr, metric: "mood" },
        ],
        readings: [
          { ts: 5000, data: { pressure: 1013.2, chg: false, odd: { a: 1 } } },
          { ts: 6000, data: {} },
        ],
        points: [],
      }),
    );
    const sink = new MemorySink();
    await outsideTrack.run([f], sink, ctx());
    expect(sink.health_.map((h) => h.r)).toEqual([{ ...hr, value: null, offsetsMs: [0, 1000], values: [90, 95] }]);
    expect(sink.readings_.get("outside:track:t1")).toEqual([{ ts: 5000, data: { pressure: 1013.2, chg: false } }]);
    expect(sink.rejected_.map((r) => r.reason).sort()).toEqual(["bad_health_record", "bad_reading"]);
  });

  it("groups older sensor values by the workout they fall in, else by UTC day", () => {
    const day = Date.UTC(2024, 0, 1);
    const c = new SensorCollector("t1");
    c.activity({ externalId: null, name: null, sport: "run", startTs: day + 1000, endTs: day + 2000 });
    const done = [
      ...c.add({ ts: day, hr: 60 }),
      ...c.add({ ts: day + 1000, hr: 100 }),
      ...c.add({ ts: day + 2000, hr: 110 }),
      ...c.add({ ts: day + 3000, hr: 70 }), // past the workout's end, so its series is complete
    ];
    expect(done.map((r) => [r.externalId, r.values])).toEqual([[`run:${day + 1000}`, [100, 110]]]);
    expect(c.finish().map((r) => [r.externalId, r.values])).toEqual([["track:t1:2024-01-01", [60, 70]]]);
  });

  it("still makes the track, with its settings, when the file holds no data", async () => {
    const f = await tempFile(
      "empty.json",
      '{"format":"outside-track","version":1,"track":{"id":"t1","name":"Empty"},"overrides":[],"points":[]}',
    );
    const sink = new MemorySink();
    await outsideTrack.run([f], sink, ctx());
    expect(sink.calls_).toEqual(["settings"]);
    expect(sink.settings_.has("outside:track:t1")).toBe(true);
  });

  it("refuses a newer format version, a file without a header and a truncated file", async () => {
    const newer = await tempFile("newer.json", '{"format":"outside-track","version":2,"track":{"id":"t1"}}');
    await expect(outsideTrack.analyse([newer], ctx())).rejects.toThrow(/version 2/);
    const headless = await tempFile("headless.json", '{"format":"outside-track","version":1,"points":[{"ts":1}]}');
    await expect(outsideTrack.run([headless], new MemorySink(), ctx())).rejects.toThrow(/header/);
    const cut = await tempFile(
      "cut.json",
      '{"format":"outside-track","version":1,"track":{"id":"t1"},"points":[{"ts":1704067200000,"lat":1,"lon":2},',
    );
    await expect(outsideTrack.analyse([cut], ctx())).rejects.toThrow();
  });
});
