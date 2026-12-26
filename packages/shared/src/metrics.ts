// Every attribute Outside records about you or your phone, in one place: where it is stored, how to
// label it, and whether a shared track may show it (docs/adr/0022-fixes-readings-and-health.md).
// A new phone sensor needs an entry here and no migration: readings are stored as JSON by key.

/**
 * - `point`: part of the location fix (`points`), with it by definition.
 * - `reading`: the phone or watch at a moment (`device_readings`), with a fix or on its own.
 * - `health`: about the person, not a track (`health_records`).
 */
export type MetricStore = "point" | "reading" | "health";

export interface MetricInfo {
  label: string;
  unit: string | null;
  store: MetricStore;
  /** Who sees it on a shared track. Health data is never shared; an unlisted key isn't either. */
  share: "always" | "opt-in" | "never";
  /** Decimals to show. */
  digits?: number;
}

export const METRICS = {
  spd: { label: "Speed", unit: "m/s", store: "point", share: "always", digits: 1 },
  alt: { label: "Altitude", unit: "m", store: "point", share: "always" },
  brg: { label: "Heading", unit: "°", store: "point", share: "always" },
  acc: { label: "Accuracy", unit: "m", store: "point", share: "opt-in" },
  act: { label: "Activity", unit: null, store: "point", share: "opt-in" },

  batt: { label: "Battery", unit: "%", store: "reading", share: "opt-in" },
  chg: { label: "Charging", unit: null, store: "reading", share: "opt-in" },
  net: { label: "Network", unit: null, store: "reading", share: "opt-in" },
  pressure: { label: "Air pressure", unit: "hPa", store: "reading", share: "opt-in", digits: 1 },
  temp: { label: "Temperature", unit: "°C", store: "reading", share: "opt-in", digits: 1 },
  /** A workout's own distance counter at that moment. */
  dist: { label: "Workout distance", unit: "m", store: "reading", share: "opt-in" },

  steps: { label: "Steps", unit: null, store: "health", share: "never" },
  hr: { label: "Heart rate", unit: "bpm", store: "health", share: "never" },
  cad: { label: "Cadence", unit: "rpm", store: "health", share: "never" },
  power: { label: "Power", unit: "W", store: "health", share: "never" },
} as const satisfies Record<string, MetricInfo>;

export type MetricKey = keyof typeof METRICS;

/** `health_records.metric`. */
export const HEALTH_METRICS = ["steps", "hr", "cad", "power"] as const;
export type HealthMetric = (typeof HEALTH_METRICS)[number];
export const isHealthMetric = (k: string): k is HealthMetric => (HEALTH_METRICS as readonly string[]).includes(k);

/** What the registry knows about a key; undefined for one it doesn't (kept, and shown by its key). */
export const metricInfo = (key: string): MetricInfo | undefined =>
  Object.hasOwn(METRICS, key) ? METRICS[key as MetricKey] : undefined;

export const metricLabel = (key: string): string => metricInfo(key)?.label ?? key;

/** "1013.2 hPa", "72 bpm", "yes": a value as text, with its unit when the registry knows one. */
export function formatMetric(key: string, value: number | string | boolean): string {
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (typeof value === "string") return value;
  const m = metricInfo(key);
  const text = m ? value.toFixed(m.digits ?? 0) : String(value);
  if (!m?.unit) return text;
  return m.unit === "%" || m.unit === "°" ? `${text}${m.unit}` : `${text} ${m.unit}`;
}
