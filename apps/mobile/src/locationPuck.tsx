// The phone's location on the Map tab, from the tracker's latest fix (src/location.ts): a blue dot in a white
// ring, as MapLibre draws it, with a wedge for the direction of travel while moving. Shown while tracking is
// on. It moves when the tracker records a fix (every few seconds on the move); it doesn't animate between
// them, which would redraw the map every frame.
import { GeoJSONSource, type ImageEntry, Images, Layer } from "@maplibre/maplibre-react-native";
import { headingArrowDataUri } from "@outside/map-styles";
import type { Feature, Point } from "geojson";
import { useMemo } from "react";
import { PixelRatio } from "react-native";
import { movingHeading } from "./lib/motion";
import { usePhoneLocation } from "./location";

const BLUE = "#33B5E5";
const RING = 9;
const DOT = 6;
const HEADING_IMAGE = "location-heading";

let images: Record<string, ImageEntry> | undefined;
/** The heading wedge, drawn once per app run at the screen's pixel ratio. */
function headingImages(): Record<string, ImageEntry> {
  const ratio = PixelRatio.get();
  images ??= { [HEADING_IMAGE]: { source: { uri: headingArrowDataUri(BLUE, ratio), scale: ratio } } };
  return images;
}

export function LocationPuck() {
  const { fix, running, live } = usePhoneLocation();
  const point = useMemo<Feature<Point> | null>(
    () => fix && { type: "Feature", properties: {}, geometry: { type: "Point", coordinates: [fix.lon, fix.lat] } },
    [fix],
  );
  if (!running || !fix || !point) return null;
  const heading = live ? movingHeading(fix.spd, fix.brg) : null;

  return (
    <>
      <Images images={headingImages()} />
      {/* Keyed: GeoJSONSource drops falsy children before cloning them, so without keys the layers' positions
          shift as the heading comes and goes, React hands one layer's instance another's id, and MapLibre RN
          throws "`id` cannot be changed". */}
      <GeoJSONSource id="location" data={point}>
        {/* Beneath the ring, so only the tip shows past the dot. */}
        {heading !== null && (
          <Layer
            key="location-heading"
            id="location-heading"
            type="symbol"
            beforeId="location-ring"
            layout={{
              "icon-image": HEADING_IMAGE,
              "icon-rotate": heading,
              "icon-rotation-alignment": "map",
              "icon-pitch-alignment": "map",
              "icon-allow-overlap": true,
              "icon-ignore-placement": true,
            }}
          />
        )}
        <Layer
          key="location-ring"
          id="location-ring"
          type="circle"
          paint={{ "circle-radius": RING, "circle-color": "#ffffff", "circle-pitch-alignment": "map" }}
        />
        <Layer
          key="location-dot"
          id="location-dot"
          type="circle"
          paint={{ "circle-radius": DOT, "circle-color": BLUE, "circle-pitch-alignment": "map" }}
        />
      </GeoJSONSource>
    </>
  );
}
