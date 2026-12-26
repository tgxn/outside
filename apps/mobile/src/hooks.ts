import type { DeviceConfig } from "@outside/shared";
import { DEFAULT_DEVICE_CONFIG, withConfigDefaults } from "@outside/shared";
import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { AppState } from "react-native";
import { Tracker, type TrackerStatus } from "../modules/outside-tracker";

/**
 * Whether the app is in the foreground. Screens that follow the tracker's events stop in the background (nothing
 * is drawn, and the tracker keeps recording without them) and catch up when this turns true again.
 */
export function useAppActive(): boolean {
  const [active, setActive] = useState(AppState.currentState !== "background");
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => setActive(s !== "background"));
    return () => sub.remove();
  }, []);
  return active;
}

/**
 * Tracker status, refreshed every few seconds and on native events while the screen is focused and the app is
 * in the foreground.
 */
export function useTrackerStatus(intervalMs = 3000): { status: TrackerStatus | null; refresh: () => Promise<void> } {
  const [status, setStatus] = useState<TrackerStatus | null>(null);
  const active = useAppActive();
  const refresh = useCallback(async () => {
    setStatus(await Tracker.getStatus());
  }, []);

  useFocusEffect(
    useCallback(() => {
      if (!active) return;
      void refresh();
      const t = setInterval(() => void refresh(), intervalMs);
      const subs = [
        Tracker.addListener("onFix", () => void refresh()),
        Tracker.addListener("onStatus", () => void refresh()),
        Tracker.addListener("onUpload", () => void refresh()),
      ];
      return () => {
        clearInterval(t);
        subs.forEach((s) => s.remove());
      };
    }, [active, refresh, intervalMs]),
  );

  return { status, refresh };
}

export function parseConfig(json: string | null | undefined): DeviceConfig {
  if (!json) return DEFAULT_DEVICE_CONFIG;
  try {
    return withConfigDefaults(JSON.parse(json) as Partial<DeviceConfig>);
  } catch {
    return DEFAULT_DEVICE_CONFIG;
  }
}
