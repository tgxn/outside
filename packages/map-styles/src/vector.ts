// One OpenMapTiles-schema layer builder; Light / Dark / Muted differ only by palette.
import type { LayerSpecification, StyleSpecification } from "@maplibre/maplibre-gl-style-spec";
import type { MapConfig } from "./config";
import type { Palette } from "./palette";

const SRC = "openmaptiles";
const FONT_REGULAR = ["Noto Sans Regular"];
const FONT_BOLD = ["Noto Sans Bold"];
const FONT_ITALIC = ["Noto Sans Italic"];
const NAME = ["coalesce", ["get", "name:en"], ["get", "name:latin"], ["get", "name"]];

export const VECTOR_ATTRIBUTION =
  '<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> ' +
  '<a href="https://www.openmaptiles.org/" target="_blank">&copy; OpenMapTiles</a> ' +
  'Data from <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>';

/** Road width ramp: width at z5 → width at z18. */
const roadWidth = (z5: number, z18: number) => ["interpolate", ["exponential", 1.5], ["zoom"], 5, z5, 18, z18];

type RoadGroup = {
  id: string;
  classes: string[];
  color: keyof Palette;
  casing: keyof Palette;
  w: [number, number];
  minzoom: number;
};

function roadGroups(): RoadGroup[] {
  return [
    {
      id: "minor",
      classes: ["minor", "service", "track"],
      color: "minor",
      casing: "casing",
      w: [0.2, 12],
      minzoom: 12,
    },
    {
      id: "secondary",
      classes: ["secondary", "tertiary"],
      color: "secondary",
      casing: "casing",
      w: [0.4, 16],
      minzoom: 9,
    },
    { id: "primary", classes: ["primary"], color: "primary", casing: "casing", w: [0.5, 18], minzoom: 7 },
    { id: "trunk", classes: ["trunk"], color: "trunk", casing: "motorwayCasing", w: [0.6, 20], minzoom: 5 },
    { id: "motorway", classes: ["motorway"], color: "motorway", casing: "motorwayCasing", w: [0.7, 22], minzoom: 4 },
  ];
}

function layers(p: Palette): unknown[] {
  const roads = roadGroups();
  return [
    { id: "background", type: "background", paint: { "background-color": p.background } },

    // ---- land ----
    {
      id: "landcover",
      type: "fill",
      source: SRC,
      "source-layer": "landcover",
      paint: {
        "fill-color": [
          "match",
          ["get", "class"],
          "wood",
          p.wood,
          "grass",
          p.grass,
          "sand",
          p.sand,
          "ice",
          p.ice,
          "wetland",
          p.wetland,
          "farmland",
          p.farmland,
          p.grass,
        ],
        "fill-opacity": ["interpolate", ["linear"], ["zoom"], 4, 0.5, 10, 1],
      },
    },
    {
      id: "landuse",
      type: "fill",
      source: SRC,
      "source-layer": "landuse",
      minzoom: 9,
      paint: {
        "fill-color": [
          "match",
          ["get", "class"],
          "residential",
          p.residential,
          ["industrial", "railway"],
          p.industrial,
          ["commercial", "retail"],
          p.commercial,
          "hospital",
          p.hospital,
          ["school", "university", "college", "kindergarten"],
          p.school,
          "cemetery",
          p.cemetery,
          ["stadium", "pitch", "playground"],
          p.park,
          p.residential,
        ],
        "fill-opacity": ["interpolate", ["linear"], ["zoom"], 9, 0.4, 13, 1],
      },
    },
    { id: "park", type: "fill", source: SRC, "source-layer": "park", paint: { "fill-color": p.park } },

    // ---- water ----
    {
      id: "waterway",
      type: "line",
      source: SRC,
      "source-layer": "waterway",
      minzoom: 8,
      paint: {
        "line-color": p.waterway,
        "line-width": [
          "interpolate",
          ["exponential", 1.4],
          ["zoom"],
          8,
          0.5,
          18,
          ["match", ["get", "class"], "river", 12, 3],
        ],
      },
    },
    { id: "water", type: "fill", source: SRC, "source-layer": "water", paint: { "fill-color": p.water } },

    // ---- airports ----
    {
      id: "aeroway-area",
      type: "fill",
      source: SRC,
      "source-layer": "aeroway",
      minzoom: 10,
      filter: ["==", ["geometry-type"], "Polygon"],
      paint: { "fill-color": p.aeroway },
    },
    {
      id: "aeroway-runway",
      type: "line",
      source: SRC,
      "source-layer": "aeroway",
      minzoom: 10,
      filter: [
        "all",
        ["==", ["geometry-type"], "LineString"],
        ["in", ["get", "class"], ["literal", ["runway", "taxiway"]]],
      ],
      paint: { "line-color": p.aeroway, "line-width": ["interpolate", ["exponential", 1.5], ["zoom"], 10, 1, 17, 40] },
    },

    // ---- buildings ----
    {
      id: "building",
      type: "fill",
      source: SRC,
      "source-layer": "building",
      minzoom: 13,
      paint: {
        "fill-color": p.building,
        "fill-outline-color": p.buildingOutline,
        "fill-opacity": ["interpolate", ["linear"], ["zoom"], 13, 0, 15, 1],
      },
    },

    // ---- boundaries ----
    {
      id: "boundary-state",
      type: "line",
      source: SRC,
      "source-layer": "boundary",
      filter: ["all", ["==", ["get", "admin_level"], 4], ["!=", ["get", "maritime"], 1]],
      minzoom: 3,
      paint: { "line-color": p.boundaryState, "line-width": 1, "line-dasharray": [3, 2] },
    },
    {
      id: "boundary-country",
      type: "line",
      source: SRC,
      "source-layer": "boundary",
      filter: ["all", ["==", ["get", "admin_level"], 2], ["!=", ["get", "maritime"], 1]],
      paint: { "line-color": p.boundaryCountry, "line-width": ["interpolate", ["linear"], ["zoom"], 0, 0.6, 10, 2] },
    },

    // ---- transportation ----
    {
      id: "road-path",
      type: "line",
      source: SRC,
      "source-layer": "transportation",
      minzoom: 14,
      filter: ["==", ["get", "class"], "path"],
      paint: { "line-color": p.path, "line-width": 1, "line-dasharray": [2, 1] },
    },
    ...roads.map((r) => ({
      id: `road-${r.id}-casing`,
      type: "line",
      source: SRC,
      "source-layer": "transportation",
      minzoom: r.minzoom,
      filter: ["in", ["get", "class"], ["literal", r.classes]],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": p[r.casing], "line-width": roadWidth(r.w[0] + 0.4, r.w[1] + 2) },
    })),
    ...roads.map((r) => ({
      id: `road-${r.id}`,
      type: "line",
      source: SRC,
      "source-layer": "transportation",
      minzoom: r.minzoom,
      filter: ["in", ["get", "class"], ["literal", r.classes]],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": p[r.color], "line-width": roadWidth(r.w[0], r.w[1]) },
    })),
    {
      id: "rail",
      type: "line",
      source: SRC,
      "source-layer": "transportation",
      minzoom: 10,
      filter: ["in", ["get", "class"], ["literal", ["rail", "transit"]]],
      paint: {
        "line-color": p.rail,
        "line-width": ["interpolate", ["linear"], ["zoom"], 10, 0.6, 16, 2],
        "line-dasharray": [3, 3],
      },
    },

    // ---- labels ----
    {
      id: "water-name",
      type: "symbol",
      source: SRC,
      "source-layer": "water_name",
      layout: { "text-field": NAME, "text-font": FONT_ITALIC, "text-size": 12, "symbol-placement": "point" },
      paint: { "text-color": p.waterLabel, "text-halo-color": p.labelHalo, "text-halo-width": 1 },
    },
    {
      id: "road-name",
      type: "symbol",
      source: SRC,
      "source-layer": "transportation_name",
      minzoom: 13,
      layout: {
        "text-field": NAME,
        "text-font": FONT_REGULAR,
        "text-size": ["interpolate", ["linear"], ["zoom"], 13, 10, 18, 13],
        "symbol-placement": "line",
        "text-rotation-alignment": "map",
      },
      paint: { "text-color": p.labelMinor, "text-halo-color": p.labelHalo, "text-halo-width": 1.2 },
    },
    {
      id: "place-minor",
      type: "symbol",
      source: SRC,
      "source-layer": "place",
      minzoom: 11,
      filter: ["in", ["get", "class"], ["literal", ["suburb", "quarter", "neighbourhood", "hamlet", "village"]]],
      layout: { "text-field": NAME, "text-font": FONT_REGULAR, "text-size": 11, "text-max-width": 8 },
      paint: { "text-color": p.labelMinor, "text-halo-color": p.labelHalo, "text-halo-width": 1.2 },
    },
    {
      id: "place-town",
      type: "symbol",
      source: SRC,
      "source-layer": "place",
      minzoom: 8,
      filter: ["==", ["get", "class"], "town"],
      layout: { "text-field": NAME, "text-font": FONT_REGULAR, "text-size": 12, "text-max-width": 8 },
      paint: { "text-color": p.labelText, "text-halo-color": p.labelHalo, "text-halo-width": 1.2 },
    },
    {
      id: "place-city",
      type: "symbol",
      source: SRC,
      "source-layer": "place",
      minzoom: 4,
      filter: ["==", ["get", "class"], "city"],
      layout: {
        "text-field": NAME,
        "text-font": FONT_BOLD,
        "text-size": ["interpolate", ["linear"], ["zoom"], 4, 11, 12, 16],
        "text-max-width": 8,
      },
      paint: { "text-color": p.labelText, "text-halo-color": p.labelHalo, "text-halo-width": 1.5 },
    },
    {
      id: "place-state",
      type: "symbol",
      source: SRC,
      "source-layer": "place",
      minzoom: 3,
      maxzoom: 9,
      filter: ["in", ["get", "class"], ["literal", ["state", "province"]]],
      layout: { "text-field": NAME, "text-font": FONT_REGULAR, "text-size": 11, "text-transform": "uppercase" },
      paint: { "text-color": p.labelMinor, "text-halo-color": p.labelHalo, "text-halo-width": 1 },
    },
    {
      id: "place-country",
      type: "symbol",
      source: SRC,
      "source-layer": "place",
      maxzoom: 8,
      filter: ["==", ["get", "class"], "country"],
      layout: {
        "text-field": NAME,
        "text-font": FONT_BOLD,
        "text-size": ["interpolate", ["linear"], ["zoom"], 1, 10, 6, 15],
        "text-max-width": 7,
      },
      paint: { "text-color": p.labelText, "text-halo-color": p.labelHalo, "text-halo-width": 1.5 },
    },
  ];
}

export function buildVectorStyle(name: string, palette: Palette, cfg: MapConfig): StyleSpecification {
  return {
    version: 8,
    name,
    glyphs: cfg.glyphs,
    sources: {
      [SRC]: { type: "vector", url: cfg.vectorTileJson, attribution: VECTOR_ATTRIBUTION },
    },
    layers: layers(palette) as LayerSpecification[],
  };
}
