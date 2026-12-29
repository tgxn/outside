// Pick a marker: a grid of the markers themselves, in the colour they'll be drawn in.
import { Tooltip, UnstyledButton } from "@mantine/core";
import { MARKER_ICONS, type MarkerIcon } from "@outside/shared";
import { MARKER_LABELS, MarkerBadge } from "./markerIcons";

const cell = (selected: boolean) => ({
  width: 34,
  height: 34,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  borderRadius: "var(--mantine-radius-md)",
  border: `2px solid ${selected ? "var(--mantine-primary-color-filled)" : "transparent"}`,
  background: selected ? "var(--mantine-primary-color-light)" : undefined,
});

export function IconPicker({
  value,
  onChange,
  color,
  follow,
}: {
  /** null: the dot (or, with `follow`, whatever the collection uses). */
  value: MarkerIcon | null;
  onChange: (icon: MarkerIcon | null) => void;
  color: string;
  /** Offer "follow the collection" first, showing the collection's own marker. */
  follow?: { icon: MarkerIcon | null; color: string };
}) {
  const options: (MarkerIcon | null)[] = follow ? [null, ...MARKER_ICONS] : [...MARKER_ICONS];
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, 34px)", gap: 4 }} role="radiogroup">
      {options.map((icon) => {
        const selected = follow ? value === icon : (value ?? "dot") === icon;
        const label = icon === null ? "Follow the collection" : MARKER_LABELS[icon];
        return (
          <Tooltip key={icon ?? "follow"} label={label} openDelay={300} withinPortal>
            <UnstyledButton
              role="radio"
              aria-checked={selected}
              aria-label={label}
              onClick={() => onChange(icon)}
              style={{
                ...cell(selected),
                // "Follow" looks like a placeholder: the collection's marker, faded, in a dashed box.
                ...(icon === null && !selected ? { border: "2px dashed var(--mantine-color-default-border)" } : {}),
              }}>
              <MarkerBadge
                faded={icon === null}
                icon={icon ?? follow?.icon ?? "dot"}
                color={icon === null ? (follow?.color ?? color) : color}
                size={24}
              />
            </UnstyledButton>
          </Tooltip>
        );
      })}
    </div>
  );
}
