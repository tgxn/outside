// Map theme follows the UI colour scheme (system by default, or the header toggle). Each scheme has its
// own theme, stored per browser; defaults come from DEFAULT_THEMES. Set in the user menu → Appearance.
import { useComputedColorScheme } from "@mantine/core";
import { useLocalStorage } from "@mantine/hooks";
import { type ColorScheme, DEFAULT_THEMES, isThemeId, type ThemeId } from "@outside/map-styles";

function useSchemeTheme(scheme: ColorScheme) {
  const [stored, set] = useLocalStorage<string>({
    key: `outside.map.theme.${scheme}`,
    defaultValue: DEFAULT_THEMES[scheme],
  });
  return [isThemeId(stored) ? stored : DEFAULT_THEMES[scheme], set as (t: ThemeId) => void] as const;
}

/** Both schemes' map themes and their setters (for the settings UI). */
export function useMapThemes() {
  const [light, setLight] = useSchemeTheme("light");
  const [dark, setDark] = useSchemeTheme("dark");
  return { light, dark, set: (scheme: ColorScheme, t: ThemeId) => (scheme === "dark" ? setDark(t) : setLight(t)) };
}

/** The map theme to draw with right now. */
export function useMapTheme(): ThemeId {
  const scheme = useComputedColorScheme("light");
  return useMapThemes()[scheme];
}
