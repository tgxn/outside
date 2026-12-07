// Small read-only map for import previews: one coloured dot cloud per source sample.
import { buildStyle } from "@outside/map-styles";
import { setWorkerUrl } from "maplibre-gl";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import { useMemo } from "react";
import Map, { Layer, NavigationControl, Source } from "react-map-gl/maplibre";
import { useMapTheme } from "./mapTheme";
import { sampleColor } from "./sampleColor";
import { useMapConfig } from "./useMapConfig";
import { FLAT_MAP } from "./flat";

setWorkerUrl(maplibreWorkerUrl);

export interface PreviewSample {
  key: string;
  coords: [number, number][];
}

export function PreviewMap({ samples, order }: { samples: PreviewSample[]; order: string[] }) {
  const mapConfig = useMapConfig();
  const theme = useMapTheme();
  const style = useMemo(() => buildStyle(theme, mapConfig), [theme, mapConfig]);
  const data = useMemo(
    () => ({
      type: "FeatureCollection" as const,
      features: samples.flatMap((s) =>
        s.coords.map((c) => ({
          type: "Feature" as const,
          properties: { color: sampleColor(Math.max(0, order.indexOf(s.key))) },
          geometry: { type: "Point" as const, coordinates: c },
        })),
      ),
    }),
    [samples, order],
  );
  const bounds = useMemo(() => {
    let w = 180,
      s = 90,
      e = -180,
      n = -90;
    for (const f of data.features) {
      const [lon, lat] = f.geometry.coordinates;
      w = Math.min(w, lon);
      e = Math.max(e, lon);
      s = Math.min(s, lat);
      n = Math.max(n, lat);
    }
    return data.features.length > 0 ? ([w, s, e, n] as [number, number, number, number]) : undefined;
  }, [data]);

  return (
    <Map
      {...FLAT_MAP}
      initialViewState={
        bounds ? { bounds, fitBoundsOptions: { padding: 30, maxZoom: 14 } } : { longitude: 0, latitude: 20, zoom: 1 }
      }
      mapStyle={style}
      style={{ width: "100%", height: 280, borderRadius: 8 }}
      attributionControl={{ compact: true }}>
      <NavigationControl position="top-right" showCompass={false} />
      <Source id="sample" type="geojson" data={data}>
        <Layer
          id="sample-points"
          type="circle"
          paint={{
            "circle-radius": 2.5,
            "circle-color": ["get", "color"],
            "circle-opacity": 0.8,
          }}
        />
      </Source>
    </Map>
  );
}

export default PreviewMap;
