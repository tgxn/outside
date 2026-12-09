// JS facade over the Kotlin `outside-tracker` module (docs/07-mobile-app.md#outside-tracker-native-module).
// Everything that must survive without JS lives natively; this is just control + read access.
import type { TrackerMode } from "@outside/shared";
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
  getEvents(limit: number): Promise<TrackerEvent[]>;
  getUploads(limit: number): Promise<UploadLogEntry[]>;
  openBatteryOptimizationSettings(): Promise<void>;
  openAppSettings(): Promise<void>;
  openLocationSettings(): Promise<void>;
}

export const Tracker = requireNativeModule<OutsideTrackerModule>("OutsideTracker");
export default Tracker;
