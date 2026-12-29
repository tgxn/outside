// The map's top corners: Settings (the left panel) with the map's credits beneath it, and Notes & Places and Map
// layers (the right-hand panels) with the compass beneath them, all the same small buttons as the rest of the
// map's (MapLibre's own ornaments are off). Credits opens MapLibre's attribution dialog. The compass shows only
// while the map is rotated, its needle's red end pointing north; tap it to turn north back up.
import { type ComponentProps, useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { FAB, useTheme } from "react-native-paper";

/**
 * The map's small round buttons, in the day sheet's surface colour with muted icons (Paper's default is the
 * bright primary container).
 */
export function MapButton(props: {
  icon: NonNullable<ComponentProps<typeof FAB>["icon"]>;
  accessibilityLabel: string;
  onPress: () => void;
  animated?: boolean;
}) {
  const theme = useTheme();
  return <FAB size="small" variant="surface" color={theme.colors.onSurfaceVariant} {...props} />;
}

/**
 * The map's bearing, passed to the compass as the camera moves. The compass keeps it in its own state, so
 * rotating the map redraws only the compass, not the whole map screen.
 */
export class BearingFeed {
  private bearing = 0;
  private listener: ((deg: number) => void) | null = null;

  set(deg: number): void {
    this.bearing = deg;
    this.listener?.(deg);
  }

  listen(fn: (deg: number) => void): () => void {
    this.listener = fn;
    fn(this.bearing);
    return () => {
      if (this.listener === fn) this.listener = null;
    };
  }
}

/** The needle's length and width, as fractions of the icon's size. */
const NEEDLE_LENGTH = 0.84;
const NEEDLE_WIDTH = 0.36;

/**
 * A compass needle: two triangles meeting at the box's centre, north in red and south in the icon colour. It's
 * symmetric about the centre, so it turns about its middle (an arrow glyph's weight sits below its centre, so
 * it looks off-centre and swings as it turns).
 */
function Needle({ size, north, south, deg }: { size: number; north: string; south: string; deg: number }) {
  const half = (size * NEEDLE_LENGTH) / 2;
  const side = (size * NEEDLE_WIDTH) / 2;
  const triangle = { width: 0, height: 0, borderLeftWidth: side, borderRightWidth: side } as const;
  return (
    <View style={[styles.needle, { width: size, height: size, transform: [{ rotate: `${-deg}deg` }] }]}>
      <View style={[triangle, styles.sides, { borderBottomWidth: half, borderBottomColor: north }]} />
      <View style={[triangle, styles.sides, { borderTopWidth: half, borderTopColor: south }]} />
    </View>
  );
}

function Compass({ feed, onPress }: { feed: BearingFeed; onPress: () => void }) {
  const theme = useTheme();
  const [deg, setDeg] = useState(0);
  useEffect(() => feed.listen((b) => setDeg(Math.round(b) % 360)), [feed]);
  // Hidden facing north, as MapLibre's is.
  if (deg === 0) return null;
  return (
    <MapButton
      accessibilityLabel="Turn the map north up"
      onPress={onPress}
      // Not animated: Paper cross-fades (and spins) the icon whenever it changes, which is every bearing update.
      animated={false}
      icon={({ size, color }) => <Needle size={size} north={theme.colors.error} south={color} deg={deg} />}
    />
  );
}

interface Props {
  /** Distance from the top of the screen (below the status bar). */
  top: number;
  bearing: BearingFeed;
  onSettings: () => void;
  onPlaces: () => void;
  onLayers: () => void;
  onCredits: () => void;
  onNorth: () => void;
}

export function MapControls({ top, bearing, onSettings, onPlaces, onLayers, onCredits, onNorth }: Props) {
  return (
    <View pointerEvents="box-none" style={[styles.bar, { top }]}>
      <View pointerEvents="box-none" style={styles.column}>
        <MapButton icon="cog-outline" accessibilityLabel="Settings and tracking" onPress={onSettings} />
        <MapButton icon="information-variant" accessibilityLabel="Map credits" onPress={onCredits} />
      </View>
      <View pointerEvents="box-none" style={styles.column}>
        <MapButton icon="map-marker-multiple-outline" accessibilityLabel="Notes and places" onPress={onPlaces} />
        <MapButton icon="layers-outline" accessibilityLabel="Map layers" onPress={onLayers} />
        <Compass feed={bearing} onPress={onNorth} />
      </View>
    </View>
  );
}

/**
 * The top row's height (one button), for the map to keep fitted tracks clear of. The buttons beneath it sit in
 * the corners' columns, which the fit's side padding clears.
 */
export const CONTROLS_HEIGHT = 40;

const styles = StyleSheet.create({
  bar: { position: "absolute", left: 12, right: 12, flexDirection: "row", justifyContent: "space-between" },
  column: { gap: 16 },
  needle: { alignItems: "center", justifyContent: "center" },
  sides: { borderLeftColor: "transparent", borderRightColor: "transparent" },
});
