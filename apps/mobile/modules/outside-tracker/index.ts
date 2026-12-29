// JS facade over the Kotlin `outside-tracker` module (docs/07-mobile-app.md#outside-tracker-native-module).
// Everything that must survive without JS lives natively; this is just control + read access.
import type { HealthMetric, TrackerMode } from "@outside/shared";
import { NativeModule, requireNativeModule } from "expo-modules-core";

export type { TrackerMode } from "@outside/shared";

export interface Fix {
  ts: number;
  lat: number;
  lon: number;
  acc: number | null;
  alt: number | null;
  vacc: number | null;
  spd: number | null;
  brg: number | null;
  src: string | null;
  batt: number | null;
  chg: boolean | null;
  net: string | null;
  mode: string | null;
}

export interface StoredFix extends Fix {
  id: number;
  uploaded: boolean;
}

export interface QueueStats {
  unsent: number;
  /** Readings (battery, network, air pressure) waiting besides the fixes. */
  unsentReadings: number;
  deadLetter: number;
  oldestUnsentTs: number | null;
  total: number;
}

export interface TrackerPermissions {
  fineLocation: boolean;
  backgroundLocation: boolean;
  notifications: boolean;
  batteryOptimizationIgnored: boolean;
  locationEnabled: boolean;
}

export interface TrackerStatus {
  paired: boolean;
  server: string | null;
  deviceId: string | null;
  trackId: string | null;
  enabled: boolean;
  running: boolean;
  mode: TrackerMode;
  authBlocked: boolean;
  lastFix: Fix | null;
  lastUpload: { at: number | null; status: string | null; error: string | null };
  queue: QueueStats;
  permissions: TrackerPermissions;
  /** JSON of the server device config (DeviceConfig), or null before the first pairing. */
  config: string | null;
  configRev: number;
  appVersion: string;
  /** The server has no endpoints for readings and health data yet: they wait. */
  serverTooOld: boolean;
  hasBarometer: boolean;
}

/** The health metrics the tracker reads. */
export type PhoneHealthMetric = Extract<HealthMetric, "steps" | "hr">;

/** An app that writes a metric to Health Connect, or the phone itself (`PHONE_SOURCE`). */
export interface HealthSourceInfo {
  source: string;
  label: string;
}

export interface HealthStatus {
  /** `install`: Android 13 or lower without the Health Connect app. */
  available: "yes" | "install" | "no";
  /** Reading while the app isn't open. */
  background: "granted" | "ask" | "unsupported";
  /** Reading what's older than 30 days. */
  history: "granted" | "ask" | "unsupported";
  metrics: Record<PhoneHealthMetric, { granted: boolean; sources: HealthSourceInfo[] }>;
  last: {
    at: number | null;
    status: "ok" | "catching_up" | "permission" | "background" | "unavailable" | "server" | "error" | null;
    sent: number;
    error: string | null;
  };
}

export interface TrackerCredentials {
  server: string;
  token: string;
  deviceId: string;
  trackId: string;
}

export interface TrackerEvent {
  ts: number;
  level: string;
  tag: string;
  msg: string;
}

export interface UploadLogEntry {
  startedAt: number;
  finishedAt: number;
  count: number;
  httpStatus: number | null;
  result: string;
}

type Events = {
  onFix: (fix: Fix & { id: number }) => void;
  onStatus: (
    s: Partial<{ running: boolean; mode: string; activeMode: string; error: string; authBlocked: boolean }>,
  ) => void;
  onUpload: (u: { status: string; sent: number; error: string | null; unsent: number; deadLetter: number }) => void;
};

declare class OutsideTrackerModule extends NativeModule<Events> {
  start(): Promise<TrackerStatus>;
  stop(): Promise<TrackerStatus>;
  setMode(mode: TrackerMode): Promise<TrackerStatus>;
  getStatus(): Promise<TrackerStatus>;
  getQueueStats(): Promise<QueueStats>;
  getFixes(from: number, to: number, limit: number): Promise<StoredFix[]>;
  flushNow(): Promise<boolean>;
  retryDeadLetter(): Promise<number>;
  exportQueue(): Promise<string>;
  setCredentials(server: string, token: string, deviceId: string, trackId: string): Promise<boolean>;
  clearCredentials(): Promise<boolean>;
  getCredentials(): Promise<TrackerCredentials | null>;
  setConfig(configJson: string, rev: number): Promise<TrackerStatus>;
  /** Saves `DeviceConfig.collect` on the phone, at once; the server gets it when it can be reached. */
  setCollect(collectJson: string): Promise<TrackerStatus>;
  getHealthStatus(): Promise<HealthStatus>;
  /** Looks for the apps that write a metric (needs its permission, with the app open). */
  refreshHealthSources(metric: PhoneHealthMetric): Promise<HealthStatus>;
  /** The Android permissions for these, without ones this phone doesn't have. Ask with `src/health.ts`. */
  healthPermissions(metrics: PhoneHealthMetric[], background: boolean, history: boolean): Promise<string[]>;
  /** Android 13 and lower only: opens Health Connect's permission screen. */
  requestHealthPermissions(permissions: string[]): Promise<boolean>;
  /** Reads health data now if it's due: without the background permission, only an open app can. */
  appOpened(): Promise<boolean>;
  openHealthConnect(): Promise<void>;
  getEvents(limit: number): Promise<TrackerEvent[]>;
  getUploads(limit: number): Promise<UploadLogEntry[]>;
  openBatteryOptimizationSettings(): Promise<void>;
  openAppSettings(): Promise<void>;
  openLocationSettings(): Promise<void>;
}

export const Tracker = requireNativeModule<OutsideTrackerModule>("OutsideTracker");
export default Tracker;
