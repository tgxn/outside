// The paired app (docs/07-mobile-app.md#app-structure): the map, with Settings sliding in from the left and
// Notes & Places from the right, each over the map. Unpaired, it sends you to pairing.
import { Redirect, Stack } from "expo-router";
import { useSession } from "../../src/session";

/** The map is always beneath a panel, even one opened directly (Settings, after pairing). */
export const unstable_settings = { anchor: "map" };

export default function PairedLayout() {
  const { creds, loading } = useSession();
  if (!loading && !creds) return <Redirect href="/pair" />;
  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Screen name="map" />
      <Stack.Screen name="settings" options={{ animation: "slide_from_left" }} />
      <Stack.Screen name="places" options={{ animation: "slide_from_right" }} />
    </Stack>
  );
}
