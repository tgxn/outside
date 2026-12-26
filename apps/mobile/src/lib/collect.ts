// What the phone records and sends (DeviceConfig.collect), as Settings changes it.
import type { CollectConfig, HealthChoice } from "@outside/shared";

export type HealthKey = "steps" | "hr";

export interface SourceRow {
  source: string;
  label: string;
  ticked: boolean;
}

/**
 * The sources to list for a metric: those found on this phone, then any ticked one it hasn't found (yet, or
 * since a reinstall), so a tick is never hidden.
 */
export function sourceRows(choice: HealthChoice, found: { source: string; label: string }[]): SourceRow[] {
  const known = new Set(found.map((f) => f.source));
  return [
    ...found
      .map((f) => ({ ...f, ticked: choice.sources.includes(f.source) }))
      .sort((a, b) => a.label.localeCompare(b.label)),
    ...choice.sources.filter((s) => !known.has(s)).map((s) => ({ source: s, label: s, ticked: true })),
  ];
}

export const setHealth = (c: CollectConfig, key: HealthKey, choice: Partial<HealthChoice>): CollectConfig => ({
  ...c,
  health: { ...c.health, [key]: { ...c.health[key], ...choice } },
});

export function toggleSource(c: CollectConfig, key: HealthKey, source: string): CollectConfig {
  const sources = c.health[key].sources;
  return setHealth(c, key, {
    sources: sources.includes(source) ? sources.filter((s) => s !== source) : [...sources, source],
  });
}

/** One line for the collapsed card: "Battery, network · steps". */
export function collectSummary(c: CollectConfig, hasBarometer: boolean): string {
  const on = [
    c.battery && "battery",
    c.network && "network",
    c.pressure && hasBarometer && "air pressure",
    c.health.steps.on && "steps",
    c.health.hr.on && "heart rate",
  ].filter((x): x is string => typeof x === "string");
  const text = ["location", ...on].join(", ");
  return text[0]!.toUpperCase() + text.slice(1);
}
