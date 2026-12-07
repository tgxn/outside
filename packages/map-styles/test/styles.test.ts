import { validateStyleMin } from "@maplibre/maplibre-gl-style-spec";
import { describe, expect, it } from "vitest";
import { buildStyle, DEFAULT_MAP_CONFIG, THEMES } from "../src";

describe("themes", () => {
  it.each(THEMES.map((t) => t.id))("%s builds a valid MapLibre style", (id) => {
    const style = buildStyle(id, DEFAULT_MAP_CONFIG);
    const errors = validateStyleMin(style);
    expect(errors.map((e) => e.message)).toEqual([]);
  });

  it("vector themes share an identical layer structure", () => {
    const ids = (t: "light" | "dark" | "muted") => buildStyle(t, DEFAULT_MAP_CONFIG).layers.map((l) => l.id);
    expect(ids("dark")).toEqual(ids("light"));
    expect(ids("muted")).toEqual(ids("light"));
  });
});
