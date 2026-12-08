import { checkIngestPoint } from "@outside/shared/validators";
import { describe, expect, it } from "vitest";
import { coordsFromMapsUrl, googleMapsPlaces, googleSavedLists, parseSavedList } from "../src/google-places";
import { googleSemantic } from "../src/google-semantic";
import { googleTimelineDevice } from "../src/google-timeline-device";
import { planSections } from "../src/registry";
import { ctx, fixtureFiles, MemorySink } from "./helpers";

const T = (iso: string) => Date.parse(iso);

describe("google-semantic", () => {
  it("is detected for the month files", async () => {
    const { sections } = await planSections(await fixtureFiles("google-semantic"));
    expect(sections.map((s) => [s.importerId, s.files.length])).toEqual([["google-semantic", 2]]);
  });

  it("analyses segments per device, and counts what has no device", async () => {
    const a = await googleSemantic.analyse(await fixtureFiles("google-semantic"), ctx());
    expect(a.sources).toEqual([
      expect.objectContaining({
        key: "google:deviceTag:111111111",
        segments: 3,
        points: 0,
        from: T("2021-03-01T00:00:00Z"),
        to: T("2021-04-01T09:30:00Z"),
      }),
    ]);
    expect(a.counts).toMatchObject({ segments: 5, unattributed: 2, places: 2, skipped: 1 });
    expect(a.needsDefaultTrack).toBe(true);
  });

  it("turns visits into stays with places and trips into moves", async () => {
    const sink = new MemorySink();
    await googleSemantic.run(await fixtureFiles("google-semantic"), sink, ctx({ places: true }));
    const tagged = sink.segments_.filter((s) => s.key === "google:deviceTag:111111111").map((s) => s.seg);
    const visit = tagged.find((s) => s.kind === "stay" && s.startTs === T("2021-03-01T00:00:00Z"))!;
    expect(visit).toMatchObject({
      geom: { type: "Point", coordinates: [151.2093, -33.8688] },
      modeConfidence: 90,
      place: {
        name: "Test Cafe",
        notes: "1 Test St\nSydney NSW",
        source: "google-visit",
        externalIds: { googlePlaceId: "PLACE_A", googleSemanticType: "TYPE_SEARCHED_ADDRESS" },
      },
      stats: { placeConfidence: "HIGH_CONFIDENCE", childVisits: [{ name: "Inner shop", placeId: "PLACE_C" }] },
    });
    const trip = tagged.find((s) => s.kind === "move")!;
    // No top-level activityType: the most likely activity wins. The timed raw path beats waypoints.
    expect(trip).toMatchObject({ mode: "in_train", modeConfidence: 75.1, distanceM: 1500 });
    expect(trip.geom).toEqual({
      type: "LineString",
      coordinates: [
        [151.2093, -33.8688],
        [151.215, -33.875],
        [151.2193, -33.8788],
      ],
    });
    expect(trip.stats).toMatchObject({ transit: { line: "T1", color: "F99D1C", stops: 2 } });

    const untagged = sink.segments_.filter((s) => s.key === null).map((s) => s.seg);
    expect(untagged.map((s) => [s.kind, s.mode ?? null])).toEqual([
      ["stay", null],
      ["move", "in_passenger_vehicle"],
    ]);
    expect(untagged[0]!.place).toMatchObject({ name: "Home", notes: "2 Home Rd" }); // named by semantic type
    expect(sink.rejected_).toHaveLength(1);
    expect(sink.allPoints()).toEqual([]); // raw path points are opt-in
  });

  it("optionally imports trip raw-path points", async () => {
    const sink = new MemorySink();
    await googleSemantic.run(await fixtureFiles("google-semantic"), sink, ctx({ rawPath: true }));
    expect(sink.points_.get("google:deviceTag:111111111")).toEqual([
      { ts: T("2021-03-01T01:10:00Z"), lat: -33.875, lon: 151.215, acc: 10, src: "fused" },
    ]);
  });
});

describe("google-saved-lists", () => {
  it("reads the list name line, and coordinates from search and data links", async () => {
    const files = await fixtureFiles("google-saved-lists");
    const { sections } = await planSections(files);
    expect(sections.map((s) => s.importerId)).toEqual(["google-saved-lists"]);
    const sink = new MemorySink();
    await googleSavedLists.run(files, sink, ctx());
    expect(sink.places_.map((p) => [p.name, p.lat, p.lon, p.collections?.[0]?.collection, p.notes])).toEqual([
      ["Dropped pin", -31.95, 115.86, "Default list", null],
      ["Dropped pin", -31.95, 115.86, "Tall Things", "Look up"],
      ["Pin with data", -30.0000001, 115.0000002, "Tall Things", null],
    ]);
    expect(sink.unresolved_).toEqual([
      { label: expect.stringContaining("Default list:"), reason: "location is 0,0" },
      { label: "Tall Things: Test Tower", reason: "the Google Maps link has no coordinates" },
    ]);
  });

  it("parses a list without a name line", () => {
    const r = parseSavedList("Title,Note,URL,Tags,Comment\n,,,,\nA,,https://x/maps/search/1,2,,\n", "Fallback");
    expect(r.list).toBe("Fallback");
    expect(r.rows).toHaveLength(1);
    expect(coordsFromMapsUrl("https://www.google.com/maps/search/-33.97,+118.06")).toEqual([-33.97, 118.06]);
  });
});

describe("google-maps-places", () => {
  it("handles old and new property names and reports 0,0", async () => {
    const files = await fixtureFiles("google-maps-places");
    const { sections } = await planSections(files);
    expect(sections.map((s) => s.importerId)).toEqual(["google-maps-places"]);
    const sink = new MemorySink();
    await googleMapsPlaces.run(files, sink, ctx());
    expect(sink.places_).toEqual([
      expect.objectContaining({
        name: "Old Format Place",
        lat: -33.8,
        lon: 151.2,
        notes: "3 Old St",
        externalIds: { googleMapsUrl: "http://maps.google.com/?cid=123", googleCid: "123" },
        collections: [{ folder: "Google Maps", collection: "Saved places" }],
      }),
      expect.objectContaining({ name: "New Format Place", notes: "4 New St\n\ntry it" }),
    ]);
    expect(sink.unresolved_).toEqual([{ label: "Nowhere", reason: "location is 0,0" }]);
  });

  it("joins saved-list CSVs to Saved Places.json by CID (or a dropped pin's spot)", async () => {
    const files = await fixtureFiles("google-places-joined");
    const { sections } = await planSections(files);
    expect(sections.map((s) => [s.importerId, s.files.length])).toEqual([["google-maps-places", 5]]);
    const sink = new MemorySink();
    await googleMapsPlaces.run(files, sink, ctx());
    const byName = new Map(sink.places_.map((p) => [p.name, p]));
    const collections = (name: string) => byName.get(name)?.collections?.map((c) => `${c.folder}/${c.collection}`);

    // In two lists: one place, both list tags, not "Saved places"; the list's note is kept.
    expect(collections("Cafe")).toEqual(["Google lists/Eating Places", "Google lists/Favourite places"]);
    expect(byName.get("Cafe")?.notes).toBe("2 B St\n\nGood coffee");
    // In no list: stays a starred "Saved places" place.
    expect(collections("Only Saved")).toEqual(["Google Maps/Saved places"]);
    // Dropped pin: matched by its spot, so it isn't imported twice.
    expect(collections("-32.5, 115.7")).toEqual(["Google lists/Camp Spots"]);
    expect(sink.places_.filter((p) => p.name === "Dropped pin")).toHaveLength(0);
    // 0,0 in Saved Places.json, but the list's link has coordinates.
    expect(byName.get("Temple")).toMatchObject({ lat: 35.0116, lon: 135.7681 });
    expect(collections("Temple")).toEqual(["Google lists/Favourite places"]);
    // A list row with no coordinates takes them from the review with the same CID; the review stays too.
    expect(sink.places_.filter((p) => p.name === "Bakery").map((p) => [p.source, p.lat, p.lon])).toEqual([
      ["google-review", -32, 116],
      ["google-saved", -32, 116],
    ]);
    // Nothing is dropped: Google's own fields, its date, and the list rows that matched.
    expect(byName.get("Cafe")?.details).toMatchObject({
      google_maps_url: "http://maps.google.com/?cid=456",
      lists: [
        expect.objectContaining({ list: "Eating Places", Note: "Good coffee" }),
        expect.objectContaining({ list: "Favourite places" }),
      ],
    });
    expect(byName.get("Only Saved")?.ts).toBe(Date.parse("2021-03-04T05:06:07Z"));
    // Nothing anywhere has this place's coordinates.
    expect(sink.unresolved_).toEqual([
      { label: "Eating Places: Mystery", reason: "the Google Maps link has no coordinates" },
    ]);
  });
});

describe("google-timeline-device", () => {
  it("imports the Android export: visits, trips, path, raw signals, frequent places", async () => {
    const files = await fixtureFiles("google-timeline-device");
    const { sections } = await planSections(files);
    expect(sections.map((s) => s.importerId)).toEqual(["google-timeline-device"]);
    const a = await googleTimelineDevice.analyse(files, ctx());
    expect(a.sources).toEqual([expect.objectContaining({ key: "google:timeline", points: 3, segments: 2 })]);

    const sink = new MemorySink();
    await googleTimelineDevice.run(files, sink, ctx({ places: true, rawSignals: true }));
    const segs = sink.segments_.map((s) => s.seg);
    expect(segs[0]).toMatchObject({
      kind: "stay",
      startTs: T("2025-01-02T00:00:00Z"),
      place: { name: "Home", externalIds: { googlePlaceId: "PLACE_H", googleSemanticType: "HOME" } },
    });
    expect(segs[1]).toMatchObject({
      kind: "move",
      mode: "in_passenger_vehicle",
      distanceM: 1400.5,
      modeConfidence: 0.95,
    });
    const pts = sink.points_.get("google:timeline")!;
    expect(pts.map((p) => p.src)).toEqual(["fused", "fused", "wifi"]);
    expect(pts[2]).toMatchObject({ acc: 12, alt: 20.5, spd: 3.5, lat: -31.953, lon: 115.863 });
    for (const p of pts) expect(checkIngestPoint(p).ok).toBe(true);
    expect(sink.places_.map((p) => p.name)).toEqual(["Home", "Work"]);
  });

  it("imports the iPhone export (top-level array, geo: strings, minute offsets)", async () => {
    const files = await fixtureFiles("google-timeline-ios");
    const { sections } = await planSections(files);
    expect(sections.map((s) => s.importerId)).toEqual(["google-timeline-device"]);
    const sink = new MemorySink();
    await googleTimelineDevice.run(files, sink, ctx({ places: true }));
    expect(sink.segments_.map((s) => [s.seg.kind, s.seg.mode ?? null, s.seg.distanceM ?? null])).toEqual([
      ["stay", null, null],
      ["move", "walking", 900],
    ]);
    expect(sink.segments_[0]!.seg.place).toMatchObject({
      name: "Visited place",
      externalIds: { googlePlaceId: "PLACE_I" },
    });
    expect(sink.points_.get("google:timeline")).toEqual([
      { ts: T("2025-02-01T02:15:00Z"), lat: -31.955, lon: 115.865, src: "fused" },
    ]);
  });
});
