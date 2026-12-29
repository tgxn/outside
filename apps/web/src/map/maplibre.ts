// Everything every MapLibre map in the app needs. Map components import FLAT_MAP from here, which also
// runs the worker setup below before any map is created.
import { setWorkerUrl } from "maplibre-gl";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";

// maplibre-gl 6 locates its worker with a dynamic `new URL(…, import.meta.url)` that bundlers can't
// follow (it breaks under Vite's dep pre-bundling and in builds). Hand it a Vite-managed URL instead.
setWorkerUrl(maplibreWorkerUrl);

// Every map is a flat, top-down map: no tilting into 3D (right-drag, Ctrl-drag or a two-finger drag
// used to pitch it). Rotation stays, with the compass to put north back up.
export const FLAT_MAP = { maxPitch: 0, pitchWithRotate: false, touchPitch: false } as const;
