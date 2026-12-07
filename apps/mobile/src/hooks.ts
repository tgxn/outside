import type { DeviceConfig } from "@outside/shared";
import { DEFAULT_DEVICE_CONFIG } from "@outside/shared";
import { useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";
import { Tracker, type TrackerStatus } from "../modules/outside-tracker";

/** Tracker status, refreshed every few seconds while the screen is focused and on native events. */
export function useTrackerStatus(intervalMs = 3000): { status: TrackerStatus | null; refresh: () => Promise<void> } {
  const [status, setStatus] = useState<TrackerStatus | null>(null);
  const refresh = useCallback(async () => {
    setStatus(await Tracker.getStatus());
  }, []);

  useFocusEffect(
    useCallback(() => {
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
    }, [refresh, intervalMs]),
  );

  return { status, refresh };
}

export function parseConfig(json: string | null | undefined): DeviceConfig {
  if (!json) return DEFAULT_DEVICE_CONFIG;
  try {
    return { ...DEFAULT_DEVICE_CONFIG, ...(JSON.parse(json) as Partial<DeviceConfig>) };
  } catch {
    return DEFAULT_DEVICE_CONFIG;
  }
}
