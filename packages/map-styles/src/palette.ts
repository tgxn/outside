// Colour tokens per theme. Base-map layers and Outside overlays both read these,
// so a track looks right on every theme (docs/12-maps-and-themes.md).

export interface Palette {
  dark: boolean;
  background: string;
  water: string;
  waterway: string;
  park: string;
  wood: string;
  grass: string;
  sand: string;
  ice: string;
  wetland: string;
  farmland: string;
  residential: string;
  industrial: string;
  commercial: string;
  hospital: string;
  school: string;
  cemetery: string;
  building: string;
  buildingOutline: string;
  aeroway: string;
  motorway: string;
  motorwayCasing: string;
  trunk: string;
  primary: string;
  secondary: string;
  minor: string;
  casing: string;
  path: string;
  rail: string;
  boundaryCountry: string;
  boundaryState: string;
  labelText: string;
  labelHalo: string;
  labelMinor: string;
  waterLabel: string;
  // overlay tokens
  fog: string;
  accent: string;
  liveHalo: string;
}

export const LIGHT: Palette = {
  dark: false,
  background: "#f6f4ef",
  water: "#a8cdea",
  waterway: "#a8cdea",
  park: "#d4ebc4",
  wood: "#cfe5bf",
  grass: "#dcedc9",
  sand: "#f2e8c9",
  ice: "#f4f7fa",
  wetland: "#d7e9df",
  farmland: "#efeedd",
  residential: "#ecebe6",
  industrial: "#e9e3ee",
  commercial: "#f1e6e3",
  hospital: "#f6dfe0",
  school: "#f3ecd7",
  cemetery: "#d9e6d2",
  building: "#e2ddd5",
  buildingOutline: "#d4cec4",
  aeroway: "#e4e2ea",
  motorway: "#f8c97a",
  motorwayCasing: "#d69a3c",
  trunk: "#fbd895",
  primary: "#ffffff",
  secondary: "#ffffff",
  minor: "#ffffff",
  casing: "#d9d3c8",
  path: "#c9b8a6",
  rail: "#b8b3ab",
  boundaryCountry: "#9b8fa8",
  boundaryState: "#c3b9cc",
  labelText: "#3d3a35",
  labelHalo: "#ffffff",
  labelMinor: "#6f6a62",
  waterLabel: "#4a7aa6",
  fog: "#2b2f36",
  accent: "#e8590c",
  liveHalo: "#ffffff",
};

export const DARK: Palette = {
  dark: true,
  background: "#1d2026",
  water: "#0f2a3d",
  waterway: "#1a3a52",
  park: "#1f2d24",
  wood: "#1e2b22",
  grass: "#222f25",
  sand: "#2c2a24",
  ice: "#2a2e35",
  wetland: "#1f2b29",
  farmland: "#23261f",
  residential: "#23262d",
  industrial: "#272530",
  commercial: "#2a2529",
  hospital: "#2e2427",
  school: "#2c2a24",
  cemetery: "#1f2a22",
  building: "#2b2f37",
  buildingOutline: "#343944",
  aeroway: "#2a2d35",
  motorway: "#5b4a2e",
  motorwayCasing: "#3a3122",
  trunk: "#4d4430",
  primary: "#3d424d",
  secondary: "#383d47",
  minor: "#30343d",
  casing: "#16181c",
  path: "#3d3a36",
  rail: "#4a4d55",
  boundaryCountry: "#6c6480",
  boundaryState: "#4a4558",
  labelText: "#d5d8de",
  labelHalo: "#1d2026",
  labelMinor: "#9aa0aa",
  waterLabel: "#6f9cc4",
  fog: "#07090c",
  accent: "#ff922b",
  liveHalo: "#1d2026",
};

export const MUTED: Palette = {
  dark: false,
  background: "#eceae6",
  water: "#d4dbe0",
  waterway: "#d4dbe0",
  park: "#e2e5dc",
  wood: "#dfe3d8",
  grass: "#e4e6de",
  sand: "#ebe8df",
  ice: "#f0f1f2",
  wetland: "#dfe4e0",
  farmland: "#e9e8e1",
  residential: "#e7e5e1",
  industrial: "#e5e3e4",
  commercial: "#e7e4e2",
  hospital: "#e8e3e3",
  school: "#e8e6e0",
  cemetery: "#e0e4dd",
  building: "#dddad5",
  buildingOutline: "#d3d0ca",
  aeroway: "#e3e2e3",
  motorway: "#f5f4f1",
  motorwayCasing: "#cfccc6",
  trunk: "#f7f6f3",
  primary: "#fbfaf8",
  secondary: "#fbfaf8",
  minor: "#fbfaf8",
  casing: "#d8d5cf",
  path: "#d5d1ca",
  rail: "#cfccc6",
  boundaryCountry: "#b9b4ad",
  boundaryState: "#d0cbc4",
  labelText: "#7d7871",
  labelHalo: "#f2f0ec",
  labelMinor: "#9c978f",
  waterLabel: "#95a3ae",
  fog: "#3b3f45",
  accent: "#c2255c",
  liveHalo: "#ffffff",
};

/** Overlay tokens used on top of the OSM Standard raster theme. */
export const OSM_RASTER: Palette = { ...LIGHT, fog: "#2b2f36", accent: "#c2255c" };
