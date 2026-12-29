// Small read-only map for import previews: one coloured dot cloud per source sample.
import { buildStyle } from "@outside/map-styles";
import { useMemo } from "react";
import Map, { Layer, NavigationControl, Source } from "react-map-gl/maplibre";
import { useMapTheme } from "../map/mapTheme";
import { sampleColor } from "../lib/colors";
import { extent } from "../lib/geo";
import { useMapConfig } from "../map/useMapConfig";
import { FLAT_MAP } from "../map/maplibre";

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
  const bounds = useMemo(() => extent(samples.flatMap((s) => s.coords)) ?? undefined, [samples]);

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
