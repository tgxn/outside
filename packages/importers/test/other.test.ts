import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { Encoder, Profile } from "@garmin/fitsdk";
import { checkHealthRecord, checkIngestPoint } from "@outside/shared/validators";
import { describe, expect, it } from "vitest";
import { csvPoints, geojson, kml } from "../src/geo-files";
import { owntracks } from "../src/owntracks";
import { planSections } from "../src/registry";
import type { ImportFile } from "../src/types";
import { fit, gpx, stravaExport, tcx } from "../src/workouts";
import { ctx, fixtureFiles, MemorySink } from "./helpers";

const T = (iso: string) => Date.parse(iso);

async function importerOf(dir: string): Promise<string[]> {
  return (await planSections(await fixtureFiles(dir))).sections.map((s) => s.importerId);
}

describe("gpx", () => {
  it("imports timed tracks as an activity with sensor values; the rest as a collection", async () => {
    expect(await importerOf("gpx")).toEqual(["gpx"]);
    const sink = new MemorySink();
    await gpx.run(await fixtureFiles("gpx"), sink, ctx({ as: "points" }));
    const pts = sink.points_.get("gpx:garmin-connect")!;
    expect(pts).toHaveLength(3);
    expect(pts[0]).toEqual({
      ts: T("2024-05-01T00:00:00Z"),
      lat: -31.95,
      lon: 115.86,
      alt: 10,
      src: "gps",
      metrics: { temp: 18 },
    });
    // Heart rate, cadence and power are the person's, one series each under the workout's key.
    expect(sink.health_.map((h) => [h.key, h.r.metric, h.r.externalId, h.r.values![0]])).toEqual([
      ["gpx:garmin-connect", "hr", `run:${T("2024-05-01T00:00:00Z")}`, 120],
      ["gpx:garmin-connect", "cad", `run:${T("2024-05-01T00:00:00Z")}`, 80],
      ["gpx:garmin-connect", "power", `run:${T("2024-05-01T00:00:00Z")}`, 200],
    ]);
    for (const h of sink.health_) expect(checkHealthRecord(h.r).ok).toBe(true);
    for (const p of pts) expect(checkIngestPoint(p).ok).toBe(true);
    expect(sink.activities[0]!.a).toMatchObject({
      name: "Morning Run",
      sport: "run",
      startTs: T("2024-05-01T00:00:00Z"),
      endTs: T("2024-05-01T00:02:00Z"),
      durationS: 120,
      elevationGainM: 4,
      stats: { avgHr: 130, maxHr: 140, type: "running" },
    });
    const features = sink.features_.get("Morning Run")!;
    expect(features.map((f) => [f.geometry.type, f.properties.kind])).toEqual([
      ["LineString", "track"],
      ["LineString", "route"],
      ["Point", "waypoint"],
    ]);
    expect(sink.targets_.get("Morning Run")).toEqual({ folder: "GPX", collection: "Morning Run", placeSource: "gpx" });
  });

  it("puts everything in a collection when asked", async () => {
    const sink = new MemorySink();
    await gpx.run(await fixtureFiles("gpx"), sink, ctx({ as: "collection" }));
    expect(sink.allPoints()).toEqual([]);
    expect(sink.features_.get("Morning Run")).toHaveLength(4);
  });
});

describe("tcx", () => {
  it("reads laps, trackpoints and the device", async () => {
    expect(await importerOf("tcx")).toEqual(["tcx"]);
    const sink = new MemorySink();
    await tcx.run(await fixtureFiles("tcx"), sink, ctx());
    const pts = sink.points_.get("tcx:edge-530:3333")!;
    expect(pts).toHaveLength(2); // the third trackpoint has no position, but its heart rate is kept
    expect(pts[0]).toMatchObject({ spd: 6.5, metrics: { dist: 0 } });
    expect(pts[0]!.metrics).toEqual({ dist: 0 });
    const externalId = "tcx:2024-06-01T00:00:00.000Z";
    const startTs = T("2024-06-01T00:00:00Z");
    expect(sink.health_.map((h) => h.r)).toEqual([
      { metric: "hr", externalId, startTs, endTs: startTs + 90_000, offsetsMs: [0, 90_000], values: [110, 130] },
      { metric: "cad", externalId, startTs, endTs: startTs, offsetsMs: [0], values: [85] },
      { metric: "power", externalId, startTs, endTs: startTs, offsetsMs: [0], values: [180] },
    ]);
    expect(sink.activities[0]!.a).toMatchObject({
      externalId: "tcx:2024-06-01T00:00:00.000Z",
      sport: "ride",
      distanceM: 800,
      durationS: 120,
      stats: { sport: "Biking", laps: 1, calories: 30 },
    });
  });
});

// The encoder's Mesg type is generic; field names are checked by the decoder round-trip instead.
const mesg = (o: Record<string, unknown>) => o as Parameters<Encoder["onMesg"]>[1];

async function writeFit(dir: string, name: string, gz = false): Promise<ImportFile> {
  const enc = new Encoder();
  const start = new Date("2024-09-01T00:00:00Z");
  const semi = (deg: number) => Math.round((deg * 2 ** 31) / 180);
  enc.onMesg(
    Profile.MesgNum.FILE_ID!,
    mesg({
      type: "activity",
      manufacturer: "garmin",
      product: 0,
      serialNumber: 12345,
      timeCreated: start,
    }),
  );
  for (let i = 0; i < 4; i++) {
    enc.onMesg(
      Profile.MesgNum.RECORD!,
      mesg({
        timestamp: new Date(start.getTime() + i * 1000),
        ...(i < 3 ? { positionLat: semi(-31.95 - i * 0.0001), positionLong: semi(115.86 + i * 0.0001) } : {}),
        altitude: 10 + i,
        heartRate: 100 + i,
        cadence: 80,
        distance: i * 10,
        speed: 3,
      }),
    );
  }
  enc.onMesg(
    Profile.MesgNum.SESSION!,
    mesg({
      timestamp: new Date(start.getTime() + 2000),
      startTime: start,
      sport: "running",
      subSport: "trail",
      totalElapsedTime: 2,
      totalTimerTime: 2,
      totalDistance: 20,
      totalAscent: 2,
      avgHeartRate: 101,
      maxHeartRate: 102,
    }),
  );
  const bytes = Buffer.from(enc.close());
  const file = path.join(dir, name);
  await writeFile(file, gz ? gzipSync(bytes) : bytes);
  return { relPath: name, absPath: file, size: (gz ? gzipSync(bytes) : bytes).length };
}

describe("fit", () => {
  it("decodes records (semicircles → degrees), session stats and the watch", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "fit-"));
    const files = [await writeFit(dir, "run.fit"), await writeFit(dir, "copy.fit.gz", true)];
    expect((await planSections(files)).sections.map((s) => [s.importerId, s.files.length])).toEqual([["fit", 2]]);
    const sink = new MemorySink();
    await fit.run(files.slice(0, 1), sink, ctx());
    const pts = sink.points_.get("fit:garmin:12345")!;
    expect(pts).toHaveLength(3);
    expect(pts[0]!.lat).toBeCloseTo(-31.95, 6);
    expect(pts[0]!.lon).toBeCloseTo(115.86, 6);
    expect(pts[1]).toMatchObject({ alt: 11, spd: 3, metrics: { dist: 10 } });
    // The last record has no position: its heart rate and distance are kept all the same.
    const hr = sink.health_.find((h) => h.r.metric === "hr")!.r;
    expect(hr).toMatchObject({ offsetsMs: [0, 1000, 2000, 3000], values: [100, 101, 102, 103] });
    expect(sink.readings_.get("fit:garmin:12345")).toEqual([{ ts: T("2024-09-01T00:00:03Z"), data: { dist: 30 } }]);
    expect(sink.activities[0]!.a).toMatchObject({
      externalId: `fit:12345:${T("2024-09-01T00:00:00Z")}`,
      sport: "run",
      distanceM: 20,
      elevationGainM: 2,
      stats: { sport: "running", subSport: "trail", avgHr: 101, maxHr: 102 },
    });
    const gzSink = new MemorySink();
    await fit.run(files.slice(1), gzSink, ctx());
    expect(gzSink.points_.get("fit:garmin:12345")).toHaveLength(3);
  });
});

describe("strava-export", () => {
  it("claims the export (beating the plain TCX importer) and names activities from the CSV", async () => {
    const files = await fixtureFiles("strava");
    expect((await planSections(files)).sections.map((s) => [s.importerId, s.files.length])).toEqual([
      ["strava-export", 2],
    ]);
    const a = await stravaExport.analyse(files, ctx());
    expect(a.sources).toEqual([expect.objectContaining({ key: "strava", label: "Strava", activities: 1, points: 2 })]);
    const sink = new MemorySink();
    await stravaExport.run(files, sink, ctx());
    expect(sink.activities[0]).toMatchObject({
      key: "strava",
      a: {
        name: "Sunday Spin",
        sport: "ride",
        externalId: "strava:111",
        stats: { stravaType: "Ride", description: "Nice" },
      },
    });
  });
});

describe("kml", () => {
  it("reads My Maps KMZ: one collection named after the map, colours, folders, timed tracks", async () => {
    expect(await importerOf("kml")).toEqual(["kml"]);
    const sink = new MemorySink();
    await kml.run(await fixtureFiles("kml"), sink, ctx());
    expect(sink.targets_.get("Test Trip")).toEqual({ folder: "My Maps", collection: "Test Trip", placeSource: "kml" });
    // Pins, lines and areas all go to the collection; the sink makes the pins places.
    const map = sink.features_.get("Test Trip")!;
    expect(map.map((f) => [f.geometry.type, f.properties.name, f.properties.color ?? null])).toEqual([
      ["Point", "Lookout", "#DB4436"],
      ["LineString", "Path", "#0ba9cc"],
      ["Polygon", "Park", null],
    ]);
    expect(map[0]!.properties).toMatchObject({
      description: "Great view\nbring water",
      folder: "Day 1",
      rating: "5",
      styleUrl: "#icon-503-DB4436-nodesc",
    });
    // My Maps' colour and icon (503 is its classic pin) become the pin's own style.
    expect(map.map((f) => f.style)).toEqual([{ color: "#DB4436", icon: "pin" }, { color: "#0ba9cc" }, {}]);
    expect(sink.places_).toEqual([]);
    expect(sink.points_.get("kml:test-trip")).toEqual([
      { ts: T("2024-07-01T00:00:00Z"), lat: -31.95, lon: 115.86, alt: 3, src: "gps" },
      { ts: T("2024-07-01T00:00:10Z"), lat: -31.951, lon: 115.861, alt: 4, src: "gps" },
    ]);
  });

  it("counts pins as places and the rest as lines and areas", async () => {
    const a = await kml.analyse(await fixtureFiles("kml"), ctx());
    expect(a.counts).toMatchObject({ places: 1, features: 2 });
  });
});

describe("geojson", () => {
  it("defaults to a collection; timed points can become track points", async () => {
    expect(await importerOf("geojson")).toEqual(["geojson"]);
    const files = await fixtureFiles("geojson");
    const asCollection = new MemorySink();
    await geojson.run(files, asCollection, ctx({ as: "collection" }));
    expect(asCollection.features_.get("stops")).toHaveLength(3);
    expect(asCollection.targets_.get("stops")).toEqual({
      folder: "GeoJSON",
      collection: "stops",
      placeSource: "geojson",
    });

    const pts = new MemorySink();
    await geojson.run(files, pts, ctx({ as: "points", timeProperty: "" }));
    expect(pts.points_.get("geojson:stops")).toEqual([
      { ts: T("2024-08-01T00:00:00Z"), lat: -31.95, lon: 115.86, acc: 8 },
      { ts: 1722470460000, lat: -31.96, lon: 115.87 },
    ]);
    expect(pts.features_.get("stops")).toHaveLength(1);
  });
});

describe("csv-points", () => {
  it("finds columns by name and handles epoch seconds and ISO times", async () => {
    expect(await importerOf("csv-points")).toEqual(["csv-points"]);
    const sink = new MemorySink();
    await csvPoints.run(await fixtureFiles("csv-points"), sink, ctx({ timeUnit: "auto" }));
    expect(sink.points_.get("csv:logger")).toEqual([
      { ts: 1722470400000, lat: -31.95, lon: 115.86, acc: 5, alt: 10, spd: 1.5 },
      { ts: T("2024-08-01T00:01:00Z"), lat: -31.951, lon: 115.861 },
    ]);
    expect(sink.rejected_.map((r) => r.reason)).toEqual(["bad_row"]);
  });
});

describe("owntracks-rec", () => {
  it("migrates .rec locations per user/device and waypoints as places", async () => {
    expect(await importerOf("owntracks")).toEqual(["owntracks-rec"]);
    const files = await fixtureFiles("owntracks");
    const a = await owntracks.analyse(files, ctx());
    expect(a.sources).toEqual([
      expect.objectContaining({ key: "owntracks:alice/pixel", label: "OwnTracks alice/pixel", points: 2 }),
    ]);
    expect(a.counts).toMatchObject({ points: 2, places: 1, skipped: 1 }); // the broken JSON line

    const sink = new MemorySink();
    await owntracks.run(files, sink, ctx());
    expect(sink.points_.get("owntracks:alice/pixel")).toEqual([
      {
        ts: 1704067200000,
        lat: -31.95,
        lon: 115.86,
        acc: 12,
        alt: 20,
        vacc: 3,
        spd: 10, // 36 km/h
        brg: 90,
        batt: 80,
        chg: true,
        net: "wifi",
        extra: { trigger: "u", monitoring: 2, ssid: "home", tid: "ap" },
      },
      { ts: 1704067320000, lat: -31.951, lon: 115.861, chg: false, net: "cell" },
    ]);
    expect(sink.places_).toEqual([
      expect.objectContaining({
        name: "Home",
        radiusM: 100,
        source: "owntracks-waypoint",
        collections: [{ folder: "OwnTracks", collection: "Regions" }],
      }),
    ]);
    expect(sink.rejected_).toHaveLength(1);
  });
});
