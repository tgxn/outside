import "../src/polyfills";

import NetInfo from "@react-native-community/netinfo";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Stack, ThemeProvider } from "expo-router";
import { StatusBar } from "expo-status-bar";
import * as SystemUI from "expo-system-ui";
import { useEffect } from "react";
import { AppState, useColorScheme } from "react-native";
import { PaperProvider } from "react-native-paper";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { Tracker } from "../modules/outside-tracker";
import { SessionProvider, useSession } from "../src/session";
import { setSyncApi, syncNow } from "../src/sync";
import { appThemes } from "../src/theme";

const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 30_000, retry: 1, refetchOnWindowFocus: false } },
});

/** Sync triggers: when paired, on app foreground (with health data that is due), and when connectivity comes back. */
function SyncTriggers() {
  const { api } = useSession();
  useEffect(() => {
    setSyncApi(api);
    if (!api) return;
    const run = () => void syncNow().catch(() => undefined);
    const opened = () => {
      run();
      void Tracker.appOpened().catch(() => undefined); // health data that's due
    };
    opened();
    const appState = AppState.addEventListener("change", (s) => s === "active" && opened());
    let wasConnected = true;
    const net = NetInfo.addEventListener((s) => {
      if (s.isConnected && !wasConnected) run();
      wasConnected = Boolean(s.isConnected);
    });
    const interval = setInterval(run, 5 * 60_000);
    return () => {
      appState.remove();
      net();
      clearInterval(interval);
    };
  }, [api]);
  return null;
}

export default function RootLayout() {
  const theme = appThemes(useColorScheme());
  // Root view behind the navigators (visible during transitions and keyboard resizes).
  useEffect(() => void SystemUI.setBackgroundColorAsync(theme.paper.colors.background), [theme]);
  return (
    <SafeAreaProvider>
      <QueryClientProvider client={queryClient}>
        <PaperProvider theme={theme.paper}>
          <ThemeProvider value={theme.nav}>
            <SessionProvider>
              <SyncTriggers />
              <StatusBar style={theme.paper.dark ? "light" : "dark"} />
              <Stack screenOptions={{ headerShown: false }}>
                <Stack.Screen name="(paired)" />
                <Stack.Screen name="pair" options={{ presentation: "modal" }} />
                <Stack.Screen name="edit" options={{ presentation: "modal" }} />
                <Stack.Screen name="debug" options={{ headerShown: true, title: "Debug log" }} />
              </Stack>
            </SessionProvider>
          </ThemeProvider>
        </PaperProvider>
      </QueryClientProvider>
    </SafeAreaProvider>
  );
}
