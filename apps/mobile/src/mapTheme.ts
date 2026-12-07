// Map theme follows the system colour scheme. Each scheme has its own theme, kept in the meta table;
// defaults come from DEFAULT_THEMES. Picked in Settings → Map; the Map tab re-renders when it changes.
import { type ColorScheme, DEFAULT_THEMES, isThemeId, type ThemeId } from "@outside/map-styles";
import { useSyncExternalStore } from "react";
import { useColorScheme } from "react-native";
import { getMeta, setMeta } from "./db";

type MapThemes = Record<ColorScheme, ThemeId>;

const key = (scheme: ColorScheme) => `map_theme_${scheme}`;

function read(scheme: ColorScheme): ThemeId {
  const v = getMeta(key(scheme));
  return isThemeId(v) ? v : DEFAULT_THEMES[scheme];
}

let current: MapThemes | null = null;
const listeners = new Set<() => void>();

function snapshot(): MapThemes {
  current ??= { light: read("light"), dark: read("dark") };
  return current;
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

export function setMapTheme(scheme: ColorScheme, theme: ThemeId): void {
  setMeta(key(scheme), theme);
  current = { ...snapshot(), [scheme]: theme };
  listeners.forEach((fn) => fn());
}

/** Both schemes' map themes (for the settings UI). */
export function useMapThemes(): MapThemes {
  return useSyncExternalStore(subscribe, snapshot);
}

/** The map theme to draw with right now. */
export function useMapTheme(): ThemeId {
  const scheme: ColorScheme = useColorScheme() === "dark" ? "dark" : "light";
  return useMapThemes()[scheme];
}
