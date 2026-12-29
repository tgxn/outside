import { COLLECTION_COLORS } from "@outside/map-styles";
import { describe, expect, it } from "vitest";
import { type MapCollection, type MapItem, markerFeatures, shownCollections } from "../src/lib/mapMarkers";

const myPlaces: MapCollection = { id: "mp", name: "My places", system: "my-places" };
const starred: MapCollection = { id: "st", name: "Starred places", color: "#f08c00", icon: "star" };
const reviews: MapCollection = { id: "rv", name: "Reviews" };

const item = (id: string, collectionIds: string[], extra: Partial<MapItem> = {}): MapItem => ({
  id,
  kind: "place",
  name: id,
  lon: 0,
  lat: 0,
  collectionIds,
  style: null,
  pending: false,
  ...extra,
});

const props = (r: ReturnType<typeof markerFeatures>) => r.features.features.map((f) => f.properties);

describe("collections on the map", () => {
  it("shows My places and starred lists until you pick, then what you picked", () => {
    expect(shownCollections([myPlaces, starred, reviews], null).map((c) => c.id)).toEqual(["mp", "st"]);
    expect(shownCollections([myPlaces, starred, reviews], ["rv"]).map((c) => c.id)).toEqual(["rv"]);
  });
});

describe("markers", () => {
  it("draws only the shown collections' items, in their collection's marker", () => {
    const r = markerFeatures([myPlaces, starred], [item("a", ["st"]), item("b", ["rv"]), item("c", ["mp"])]);
    expect(props(r).map((p) => [p?.id, p?.icon])).toEqual([
      ["c", `outside-marker-dot-${COLLECTION_COLORS[0].slice(1)}-10`],
      ["a", "outside-marker-star-f08c00-10"],
    ]);
    expect(r.images).toHaveLength(2);
  });

  it("uses an item's own style over its collection's, and notes default to a speech bubble", () => {
    const r = markerFeatures(
      [starred],
      [
        item("a", ["st"], { style: { color: "#2f9e44", icon: "pin", size: 1.5, opacity: 0.5 } }),
        item("n", ["st"], { kind: "note" }),
        item("m", ["st"], { kind: "note", style: { icon: "flag" } }),
      ],
    );
    expect(props(r)[0]).toMatchObject({ icon: "outside-marker-pin-2f9e44-15", anchor: "bottom", opacity: 0.5 });
    // A collection's icon applies to its notes too, unless the note has its own.
    expect(props(r)[1]?.icon).toBe("outside-marker-star-f08c00-10");
    expect(props(r)[2]?.icon).toBe("outside-marker-flag-f08c00-10");
    expect(props(markerFeatures([myPlaces], [item("n", ["mp"], { kind: "note" })]))[0]?.icon).toMatch(
      /^outside-marker-note-/,
    );
  });

  it("draws an item in two shown collections once, by the first", () => {
    const r = markerFeatures([starred, myPlaces], [item("a", ["mp", "st"])]);
    expect(props(r).map((p) => p?.icon)).toEqual(["outside-marker-star-f08c00-10"]);
  });

  it("puts a new unsynced item with no collection in My places", () => {
    const r = markerFeatures([myPlaces], [item("new", [], { pending: true }), item("old", [])]);
    expect(props(r).map((p) => p?.id)).toEqual(["new"]);
  });
});
