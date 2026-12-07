import {
  type MantineColorScheme,
  Modal,
  SegmentedControl,
  Select,
  Stack,
  Text,
  useMantineColorScheme,
} from "@mantine/core";
import { type ColorScheme, THEMES, type ThemeId } from "@outside/map-styles";
import { useMapThemes } from "../map/mapTheme";

const THEME_OPTIONS = THEMES.map((t) => ({ value: t.id, label: t.label }));

/** UI colour scheme, and which map theme each scheme uses. Stored in this browser. */
export function AppearanceModal({ opened, onClose }: { opened: boolean; onClose: () => void }) {
  const { colorScheme, setColorScheme } = useMantineColorScheme();
  const themes = useMapThemes();

  const select = (scheme: ColorScheme, label: string) => (
    <Select
      label={label}
      data={THEME_OPTIONS}
      value={themes[scheme]}
      allowDeselect={false}
      onChange={(v) => v && themes.set(scheme, v as ThemeId)}
      comboboxProps={{ withinPortal: true }}
    />
  );

  return (
    <Modal opened={opened} onClose={onClose} title="Appearance" size="sm">
      <Stack>
        <Stack gap={4}>
          <Text size="sm" fw={500}>
            Colour scheme
          </Text>
          <SegmentedControl
            fullWidth
            value={colorScheme}
            onChange={(v) => setColorScheme(v as MantineColorScheme)}
            data={[
              { value: "auto", label: "System" },
              { value: "light", label: "Light" },
              { value: "dark", label: "Dark" },
            ]}
          />
        </Stack>
        <Text size="sm" c="dimmed">
          The map switches theme with the colour scheme.
        </Text>
        {select("light", "Map in light mode")}
        {select("dark", "Map in dark mode")}
      </Stack>
    </Modal>
  );
}
