import MaterialCommunityIcons from "@expo/vector-icons/MaterialCommunityIcons";
import { Redirect, Tabs } from "expo-router";
import type { ComponentProps } from "react";
import type { ColorValue } from "react-native";
import { useSession } from "../../src/session";

type IconName = ComponentProps<typeof MaterialCommunityIcons>["name"];
const icon =
  (name: IconName) =>
  ({ color, size }: { color: ColorValue; size: number }) => (
    <MaterialCommunityIcons name={name} color={color as string} size={size} />
  );

export default function TabsLayout() {
  const { creds, loading } = useSession();
  if (!loading && !creds) return <Redirect href="/pair" />;
  return (
    <Tabs screenOptions={{ headerShown: false }}>
      <Tabs.Screen name="map" options={{ title: "Map", tabBarIcon: icon("map") }} />
      <Tabs.Screen name="notes" options={{ title: "Notes & Places", tabBarIcon: icon("note-text-outline") }} />
      <Tabs.Screen name="tracking" options={{ title: "Tracking", tabBarIcon: icon("crosshairs-gps") }} />
      <Tabs.Screen name="settings" options={{ title: "Settings", tabBarIcon: icon("cog-outline") }} />
    </Tabs>
  );
}
