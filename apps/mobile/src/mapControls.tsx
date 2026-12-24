// The map's top corners: Settings (the left panel) with the map's credits beneath it, and Notes & Places and Map
// layers (the right-hand panels) with the compass beneath them, all the same small buttons as the rest of the
// map's (MapLibre's own ornaments are off). Credits opens MapLibre's attribution dialog. The compass shows only
// while the map is rotated, its arrow pointing north; tap it to turn north back up.
import MaterialCommunityIcons from "@expo/vector-icons/MaterialCommunityIcons";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { FAB } from "react-native-paper";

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

function Compass({ feed, onPress }: { feed: BearingFeed; onPress: () => void }) {
  const [deg, setDeg] = useState(0);
  useEffect(() => feed.listen((b) => setDeg(Math.round(b) % 360)), [feed]);
  // Hidden facing north, as MapLibre's is.
  if (deg === 0) return null;
  return (
    <FAB
      size="small"
      accessibilityLabel="Turn the map north up"
      onPress={onPress}
      // Not animated: Paper cross-fades (and spins) the icon whenever it changes, which is every bearing update.
      animated={false}
      icon={({ size, color }) => (
        // Turned as a square box about its centre. The glyph gets lineHeight = size, as Paper's own icons do;
        // without it the text box is taller than wide, so the arrow sits low and wobbles as it turns.
        <View style={{ width: size, height: size, transform: [{ rotate: `${-deg}deg` }] }}>
          <MaterialCommunityIcons name="navigation" size={size} color={color} style={{ lineHeight: size }} />
        </View>
      )}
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
        <FAB icon="cog-outline" size="small" accessibilityLabel="Settings and tracking" onPress={onSettings} />
        <FAB icon="information-variant" size="small" accessibilityLabel="Map credits" onPress={onCredits} />
      </View>
      <View pointerEvents="box-none" style={styles.column}>
        <FAB icon="map-marker-multiple-outline" size="small" accessibilityLabel="Notes and places" onPress={onPlaces} />
        <FAB icon="layers-outline" size="small" accessibilityLabel="Map layers" onPress={onLayers} />
        <Compass feed={bearing} onPress={onNorth} />
      </View>
    </View>
  );
}

/** The controls' height down the screen (one button), for the map to keep fitted tracks clear of. */
export const CONTROLS_HEIGHT = 40;

const styles = StyleSheet.create({
  bar: { position: "absolute", left: 12, right: 12, flexDirection: "row", justifyContent: "space-between" },
  column: { gap: 16 },
});
