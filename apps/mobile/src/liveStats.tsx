// The map's live row, under the day controls: the phone's speed, heading and altitude, and whether it's
// climbing. It reads the tracker's latest fix (src/location.ts), the same one that places the location dot and
// its heading arrow, so the two agree. Shown while tracking is on. Speed and heading are live only while fixes
// keep coming (the tracker sends none while the phone is still); heading is the direction of travel (GPS
// bearing), so it shows only while moving. Altitude is what Android reports, as the tracker records it.
import MaterialCommunityIcons from "@expo/vector-icons/MaterialCommunityIcons";
import type { ComponentProps } from "react";
import { StyleSheet, View } from "react-native";
import { Text, useTheme } from "react-native-paper";
import { altitudeTrend, formatHeading, formatSpeed, movingHeading } from "./lib/motion";
import { usePhoneLocation } from "./location";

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
  const { fix, running, live, alts } = usePhoneLocation();
  if (!running || !fix) return null;
  const speed = live ? fix.spd : null;
  const heading = live ? movingHeading(fix.spd, fix.brg) : null;
  const trend = live ? altitudeTrend(alts) : null;
  const altitude = fix.alt;

  return (
    <View style={styles.row}>
      <Stat icon="speedometer" dim={speed === null} text={speed === null ? "–" : formatSpeed(speed)} />
      <Stat
        icon="navigation"
        rotate={heading ?? undefined}
        dim={heading === null}
        text={heading === null ? "–" : formatHeading(heading)}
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
