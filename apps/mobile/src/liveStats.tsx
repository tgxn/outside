// The map's live row, under the day controls: the phone's speed, heading and altitude, and whether it's
// climbing. It uses the map's own location updates (about once a second while the map is open), the same
// ones that place the location dot and its heading arrow, so the two agree. Heading is the direction of
// travel (GPS bearing), so it shows only while moving. Altitude is what Android reports, as the tracker
// records it.
import MaterialCommunityIcons from "@expo/vector-icons/MaterialCommunityIcons";
import { type GeolocationPosition, LocationManager } from "@maplibre/maplibre-react-native";
import { type ComponentProps, useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { Text, useTheme } from "react-native-paper";
import { addAltSample, type AltSample, altitudeTrend, formatHeading, formatSpeed, STILL_SPEED } from "./lib/motion";

type IconName = ComponentProps<typeof MaterialCommunityIcons>["name"];

const TREND_ICON = { up: "trending-up", down: "trending-down", level: "trending-neutral" } as const;

function Stat({ icon, rotate, dim, text }: { icon: IconName; rotate?: number; dim?: boolean; text: string }) {
  const theme = useTheme();
  return (
    <View style={styles.stat}>
      <MaterialCommunityIcons
        name={icon}
        size={18}
        color={theme.colors.onSurface}
        style={{ opacity: dim ? 0.35 : 1, transform: rotate === undefined ? undefined : [{ rotate: `${rotate}deg` }] }}
      />
      <Text variant="labelLarge" style={styles.text}>
        {text}
      </Text>
    </View>
  );
}

export function LiveStats() {
  const [live, setLive] = useState<{ pos: GeolocationPosition; alts: AltSample[] } | null>(null);

  useEffect(() => {
    const onPosition = (pos: GeolocationPosition) =>
      setLive((prev) => {
        const alts = prev?.alts ?? [];
        const alt = pos.coords.altitude;
        return { pos, alts: alt === null ? alts : addAltSample(alts, { ts: pos.timestamp, alt }) };
      });
    LocationManager.addListener(onPosition);
    return () => LocationManager.removeListener(onPosition);
  }, []);

  if (!live) return null;
  const { speed, heading, altitude } = live.pos.coords;
  const moving = heading !== null && (speed === null || speed >= STILL_SPEED);
  const trend = altitudeTrend(live.alts);

  return (
    <View style={styles.row}>
      <Stat icon="speedometer" dim={speed === null} text={speed === null ? "–" : formatSpeed(speed)} />
      <Stat
        icon="navigation"
        rotate={moving ? heading : undefined}
        dim={!moving}
        text={moving ? formatHeading(heading) : "–"}
      />
      <Stat
        icon={TREND_ICON[trend ?? "level"]}
        dim={trend === null}
        text={altitude === null ? "–" : `${Math.round(altitude)} m`}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-around", paddingVertical: 4 },
  stat: { flexDirection: "row", alignItems: "center", gap: 4 },
  text: { fontVariant: ["tabular-nums"] },
});
