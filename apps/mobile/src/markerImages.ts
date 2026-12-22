// Marker images for the Map tab. React Native has no canvas, so @outside/map-styles draws each marker
// itself (the web's shapes, painted the same way) as a PNG data: URI, at the screen's pixel ratio so the map
// shows it 1:1. Each is drawn once per app run, a few at a time between frames so the UI stays responsive:
// a marker shows up as soon as its image is ready.
import type { ImageEntry } from "@maplibre/maplibre-react-native";
import { markerDataUri } from "@outside/map-styles";
import { useEffect, useMemo, useState } from "react";
import { PixelRatio } from "react-native";
import type { MarkerImage } from "./lib/mapMarkers";

const ratio = PixelRatio.get();
const drawn = new Map<string, string>();
/** Time to spend drawing before letting a frame through. */
const SLICE_MS = 12;

/** The images that are ready, keyed by id, for MapLibre's <Images>. */
export function useMarkerImages(wanted: MarkerImage[]): Record<string, ImageEntry> {
  const [version, setVersion] = useState(0);
  const missing = useMemo(() => wanted.filter((m) => !drawn.has(m.id)), [wanted, version]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (missing.length === 0) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    let next = 0;
    const work = () => {
      const start = Date.now();
      while (next < missing.length && Date.now() - start < SLICE_MS) {
        const m = missing[next++]!;
        if (!drawn.has(m.id)) drawn.set(m.id, markerDataUri(m.shape, m.color, m.size, ratio));
      }
      if (cancelled) return;
      if (next < missing.length) timer = setTimeout(work, 0);
      else setVersion((v) => v + 1);
    };
    timer = setTimeout(work, 0);
    // Whatever was drawn stays drawn; the next run shows it.
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [missing]);

  return useMemo(() => {
    const out: Record<string, ImageEntry> = {};
    for (const m of wanted) {
      const uri = drawn.get(m.id);
      if (uri) out[m.id] = { source: { uri, scale: ratio } };
    }
    return out;
  }, [wanted, version]); // eslint-disable-line react-hooks/exhaustive-deps
}
