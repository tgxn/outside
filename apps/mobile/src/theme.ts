// One theme for the whole app: Paper's MD3 light/dark, with the navigation theme (tab bar,
// headers, screen backgrounds) derived from it so expo-router's navigators don't stay light.
import { DarkTheme as NavDark, DefaultTheme as NavLight } from "expo-router";
import { MD3DarkTheme, MD3LightTheme, type MD3Theme } from "react-native-paper";

export type AppThemes = { paper: MD3Theme; nav: typeof NavLight };

function navFrom(paper: MD3Theme, base: typeof NavLight): typeof NavLight {
  return {
    ...base,
    dark: paper.dark,
    colors: {
      ...base.colors,
      primary: paper.colors.primary,
      background: paper.colors.background,
      card: paper.colors.elevation.level2,
      text: paper.colors.onSurface,
      border: paper.colors.outlineVariant,
      notification: paper.colors.error,
    },
  };
}

const LIGHT: AppThemes = { paper: MD3LightTheme, nav: navFrom(MD3LightTheme, NavLight) };
const DARK: AppThemes = { paper: MD3DarkTheme, nav: navFrom(MD3DarkTheme, NavDark) };

export const appThemes = (scheme: string | null | undefined): AppThemes => (scheme === "dark" ? DARK : LIGHT);
