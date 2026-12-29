// API contract types shared by server, web and mobile.
// Conventions (docs/adr/0005-ids-and-time.md): ids are UUIDv7 strings, times are epoch ms UTC,
// units are metres, m/s, degrees and %.

import type { HealthMetric } from "./metrics";

export type Role = "admin" | "user";
export type TrackSourceType = "phone" | "import" | "ha" | "vehicle" | "watch" | "manual";
export type PointSource = "gps" | "fused" | "network" | "wifi" | "cell" | "passive" | "manual" | "unknown";
export type NetworkType = "wifi" | "cell" | "none";
/** Shares are read-only (docs/adr/0023-read-only-shares.md): only the owner changes a track. */
export type TrackAccess = "owner" | "read";
export type TrackerMode = "off" | "significant" | "move" | "auto";
/** When the phone uploads (docs/07-mobile-app.md#upload). `daily`: once a day, not after each fix. */
export type UploadPolicy = "auto" | "daily" | "wifi" | "charging" | "manual";

export type ApiErrorCode =
  | "validation_failed"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "payload_too_large"
  | "rate_limited"
  | "internal";

export interface ApiErrorBody {
  error: { code: ApiErrorCode; message: string; details?: unknown };
}

// ---------- users & auth ----------

export interface User {
  id: string;
  username: string;
  displayName: string | null;
  role: Role;
  canUpload: boolean;
  timezone: string;
  createdAt: number;
  disabledAt: number | null;
}

export interface SetupStatus {
  needed: boolean;
}

export interface SetupRequest {
  username: string;
  password: string;
  displayName?: string;
  timezone?: string;
}

export interface LoginRequest {
  username: string;
  password: string;
}

export interface MeResponse {
  user: User;
  device: Device | null;
  /** What your shares show unless one has its own choice (`SHARE_OPTIONS` keys). */
  shareFields: string[];
}

export interface UpdateMeRequest {
  shareFields: string[];
}

export interface CreateUserRequest {
  username: string;
  password: string;
  displayName?: string;
  role?: Role;
  canUpload?: boolean;
  timezone?: string;
}

export interface UpdateUserRequest {
  displayName?: string | null;
  role?: Role;
  canUpload?: boolean;
  timezone?: string;
  disabled?: boolean;
}

// ---------- tracks ----------

export interface ProcessingStageConfig {
  id: string;
  enabled: boolean;
  params: Record<string, unknown>;
}

export interface ProcessingConfig {
  preset: string;
  stages: ProcessingStageConfig[];
}

export interface Track {
  id: string;
  ownerId: string;
  name: string;
  sourceType: TrackSourceType;
  originKey: string | null;
  color: string;
  icon: string | null;
  haPublish: boolean;
  pointCount: number;
  firstTs: number | null;
  lastTs: number | null;
  activeVersionId: string | null;
  /** The processing preset, and whether any stage differs from it ("Phone (good GPS), custom"). */
  processing: { preset: string; custom: boolean };
  access: TrackAccess;
  /** The device that owns this track (1:1), or null for import/manual tracks. */
  deviceId: string | null;
  createdAt: number;
  updatedAt: number;
}

/** `GET /tracks/:id/contents`: what a track holds, for deciding whether to keep it. */
export interface TrackContents {
  trackId: string;
  points: { raw: number; processed: number | null; firstTs: number | null; lastTs: number | null };
  /** The active processed version (null while the track has only raw points). */
  version: { id: string; status: string; pipelineVersion: string; createdAt: number } | null;
  /** Imported visits and trips, plus the active version's own (source "pipeline"). */
  segments: { source: "pipeline" | "import"; kind: "stay" | "move"; count: number }[];
  /** Distinct places among the visits. */
  placesVisited: number;
  /** Workouts (GPX, FIT, TCX, Strava). */
  activities: number;
  /** Phone and watch readings (battery, network, air pressure, …); null if the share shows none. */
  readings: number | null;
  /** Days with data per year (from the day summaries; raw points while the track has none). */
  years: { year: number; days: number; points: number; distanceM: number | null }[];
  /**
   * Imports that wrote to this track, newest first; null if the share doesn't show them. Live uploads
   * have no import.
   */
  imports: { id: string; label: string; createdAt: number; points: number; segments: number }[] | null;
  /** Points that came from a device or the API rather than an import. */
  livePoints: number;
}

/** Tracks are normally created by a device or an import; this is for manual tracks. */
export interface CreateTrackRequest {
  name: string;
  sourceType?: TrackSourceType;
  color?: string;
  icon?: string | null;
  ownerId?: string; // admin only: create on behalf of another user
}

export interface UpdateTrackRequest {
  name?: string;
  color?: string;
  icon?: string | null;
  haPublish?: boolean;
}

export interface TrackAccessEntry {
  userId: string;
  username: string;
  /** What this share shows besides the basics (`SHARE_OPTIONS` keys); null follows your default. */
  fields: string[] | null;
}

export interface ShareTrackRequest {
  userId: string;
  fields: string[] | null;
}

// ---------- track export (docs/adr/0020-track-export-format.md) ----------

/**
 * An Outside track export (`GET /tracks/:id/export`), read back by the `outside-track` importer.
 * The server writes the members in this order, header first and points last, so readers can stream
 * it in one pass. Points are `IngestPoint`s, the same shape as live ingest.
 */
export interface TrackExportFile {
  format: "outside-track";
  version: 1;
  exportedAt: number;
  /** Server version that wrote it. */
  generator: string;
  track: TrackExportTrack;
  overrides: TrackExportOverride[];
  activities: TrackExportActivity[];
  /** Imported visits and trips (processing's own are rebuilt by the importing server). */
  segments: TrackExportSegment[];
  /** Health records its workouts brought (older files have them in `points[].metrics`). */
  health?: HealthRecordData[];
  /** Phone and watch readings (older files have them on the points). */
  readings?: DeviceReading[];
  points: IngestPoint[];
}

export interface TrackExportTrack {
  /** The track's id on the server that exported it. */
  id: string;
  name: string;
  sourceType: TrackSourceType;
  color: string;
  icon: string | null;
  /** Informational "created from" key. */
  originKey: string | null;
  /** Import source keys routed to this track, so later imports of the same sources find it. */
  origins: string[];
  processing: ProcessingConfig;
  haPublish: boolean;
  pointCount: number;
  firstTs: number | null;
  lastTs: number | null;
  createdAt: number;
}

export interface TrackExportOverride {
  fromTs: number;
  toTs: number;
  action: "exclude" | "include";
  note: string | null;
}

export interface TrackExportActivity {
  externalId: string | null;
  name: string | null;
  sport: string;
  startTs: number;
  endTs: number;
  distanceM: number | null;
  durationS: number | null;
  movingS: number | null;
  elevationGainM: number | null;
  stats: Record<string, unknown> | null;
  sourceFile: string | null;
}

export interface TrackExportSegment {
  /** Files from Outside 0.3 and earlier say "google"; the importer doesn't read it. */
  source: "import";
  kind: "stay" | "move";
  startTs: number;
  endTs: number;
  /** GeoJSON geometry. */
  geom: { type: string; coordinates: unknown } | null;
  mode: string | null;
  modeConfidence: number | null;
  distanceM: number | null;
  stats: Record<string, unknown> | null;
  /** The visited place, whole. */
  place: TrackExportPlace | null;
}

export interface TrackExportPlace {
  name: string;
  notes: string | null;
  /** A point on the place (its centre for a point place). */
  lat: number;
  lon: number;
  radiusM: number | null;
  source: string;
  externalIds: Record<string, string> | null;
  details: Record<string, unknown> | null;
  sourceTs: number | null;
  style: ItemStyle | null;
}

/** Minimal user listing any user can see, for choosing who to share a track with. */
export interface UserDirectoryEntry {
  id: string;
  username: string;
  displayName: string | null;
}

// ---------- devices ----------

/** Whether a health metric is read from Health Connect, and which of its sources are sent. */
export interface HealthChoice {
  on: boolean;
  /** App package names, and `PHONE_SOURCE` for the phone's own step counter. */
  sources: string[];
}

/** What the phone records and sends besides its location (docs/07-mobile-app.md#what-the-phone-sends). */
export interface CollectConfig {
  battery: boolean;
  network: boolean;
  pressure: boolean;
  /** Take readings this often while the phone is still; 0 = only with a fix. */
  stillMinutes: number;
  health: {
    steps: HealthChoice;
    hr: HealthChoice;
    /** Read what Health Connect has from before the last 30 days too. */
    history: boolean;
    send: "hourly" | "daily" | "manual";
  };
}

export interface DeviceConfig {
  mode: TrackerMode;
  modes: {
    significant: { intervalS: number; minDistanceM: number };
    move: { intervalS: number; minDistanceM: number };
    auto: { moveSpeedMps: number; stillMinutes: number; stillRadiusM: number };
  };
  upload: { policy: UploadPolicy; minIntervalS: number; batchSize: number };
  retainSentDays: number;
  heartbeatMinutes: number;
  collect: CollectConfig;
}

export interface DeviceStatus {
  battery?: number;
  queue?: { unsent: number; deadLetter: number; oldestUnsentTs: number | null };
  permissions?: Record<string, boolean>;
  mode?: TrackerMode;
  appVersion?: string;
}

/** pending: created, never paired · active: a phone holds a valid token · revoked: token withdrawn. */
export type DeviceState = "pending" | "active" | "revoked";

export interface Device {
  id: string;
  userId: string;
  name: string;
  platform: string | null;
  /** The track this device owns (created with the device, named after it). */
  trackId: string;
  state: DeviceState;
  config: DeviceConfig;
  configRev: number;
  pairedAt: number | null;
  lastSeenAt: number | null;
  lastStatus: DeviceStatus | null;
  createdAt: number;
  revokedAt: number | null;
}

export interface CreateDeviceRequest {
  name: string;
  userId?: string; // admin only: create for another user
}

export interface CreateDeviceResult {
  device: Device;
  track: Track;
  pairing: PairingCode;
}

export interface PairingCode {
  code: string;
  qrUri: string;
  expiresAt: number;
}

export interface PairRequest {
  code: string;
  platform?: string;
  appVersion?: string;
}

export interface DeviceLoginRequest {
  username: string;
  password: string;
  /** Name for a new device (and its track). Ignored when re-pairing an existing device. */
  name: string;
  /** Re-pair this existing device (same track) instead of creating a new one. */
  deviceId?: string;
  platform?: string;
  appVersion?: string;
}

export interface PairResult {
  deviceId: string;
  token: string;
  trackId: string;
  config: DeviceConfig;
  configRev: number;
}

export interface UpdateDeviceRequest {
  /** Renames the device and its track together. */
  name?: string;
  config?: DeviceConfig;
}

export interface DeviceConfigResponse {
  trackId: string;
  config: DeviceConfig;
  configRev: number;
  serverTime: number;
}

// ---------- ingest ----------

export interface IngestPoint {
  ts: number; // epoch ms of the fix
  lat: number;
  lon: number;
  acc?: number;
  alt?: number;
  vacc?: number;
  spd?: number;
  brg?: number;
  src?: PointSource;
  batt?: number;
  chg?: boolean;
  net?: NetworkType;
  act?: string;
  actConf?: number;
  /** Other readings taken with the fix (air pressure, a watch's temperature), by registry key. */
  metrics?: Record<string, number>;
  extra?: Record<string, unknown>;
}

/** The device token identifies the device, and so its track; the batch carries only points. */
export interface IngestBatch {
  points: IngestPoint[];
}

/** Values by registry key (`METRICS`): `{ batt: 81, chg: false, net: "wifi", pressure: 1013.2 }`. */
export type ReadingData = Record<string, number | string | boolean>;

/**
 * The phone (or watch) at one moment (`device_readings`). One taken with a fix has the fix's time; one
 * taken while the phone was still stands on its own.
 */
export interface DeviceReading {
  ts: number;
  data: ReadingData;
}

export interface IngestReadingsBatch {
  readings: DeviceReading[];
}

/**
 * A health record as its source has it (docs/adr/0022): one `value` for the whole span (steps), or a
 * series inside it (heart rate): `values[i]` measured at `startTs + offsetsMs[i]`.
 */
export interface HealthRecordData {
  metric: HealthMetric;
  /** The source's own id for the record: sending it again changes nothing. */
  externalId: string;
  /** The app or device that measured it, when known. */
  origin?: string | null;
  startTs: number;
  endTs: number;
  value?: number | null;
  offsetsMs?: number[] | null;
  values?: number[] | null;
}

export interface IngestHealthRecord extends HealthRecordData {
  /** When the source last changed it: a newer edit replaces the stored record. */
  modifiedAt?: number;
}

export interface IngestHealthBatch {
  records: IngestHealthRecord[];
}

export type IngestRejectReason = "invalid" | "not_finite" | "lat_range" | "lon_range" | "ts_future" | "ts_ancient";

/** `POST /ingest/readings` and `POST /ingest/health` (`updated`: edits that replaced a stored record). */
export interface IngestDataResult {
  accepted: number;
  updated: number;
  duplicates: number;
  rejected: { index: number; reason: IngestRejectReason }[];
  configRev: number;
}

export interface IngestResult {
  accepted: number;
  duplicates: number;
  rejected: { index: number; reason: IngestRejectReason }[];
  configRev: number;
}

// ---------- queries ----------

export interface PointOut {
  ts: number;
  lat: number;
  lon: number;
  acc: number | null;
  alt: number | null;
  spd: number | null;
  brg: number | null;
  src: string | null;
  batt: number | null;
}

/** `GET /points/detail?track&ts`: everything known about one point, for the map's point popup. */
/** On a shared track, what the share doesn't show is null (or missing, for readings). */
export interface PointDetail {
  trackId: string;
  /** The raw point's time (the nearest to the asked time, within an hour). */
  ts: number;
  raw: {
    lat: number;
    lon: number;
    acc: number | null;
    alt: number | null;
    /** Vertical accuracy (m). */
    vacc: number | null;
    spd: number | null;
    brg: number | null;
    src: string | null;
    act: string | null;
    actConf: number | null;
    receivedAt: number | null;
    extra: Record<string, unknown> | null;
  };
  /** Each reading key's value nearest the point (within 30 min), with the time it was taken. */
  readings: { key: string; value: number | string | boolean; ts: number }[];
  /** Your own heart rate, cadence and power nearest the point (within 5 min), per origin. Never shared. */
  health: { metric: HealthMetric; value: number; ts: number; origin: string | null }[];
  /** The active version's point at this time (null when cleaning dropped it, or there's no version). */
  processed: { lat: number; lon: number; spd: number | null; state: string | null; shiftM: number } | null;
  /** Why the active version flagged or dropped this point. */
  flags: { stage: string; flag: string; detail: Record<string, unknown> | null }[];
  /** The raw fixes either side: time gap, distance and the speed that implies. */
  prev: { dtMs: number; distM: number } | null;
  next: { dtMs: number; distM: number } | null;
  /** The visit or trip this point falls in (imported first, else the one processing found). */
  segment: {
    kind: "stay" | "move";
    source: string;
    startTs: number;
    endTs: number;
    mode: string | null;
    placeName: string | null;
    distanceM: number | null;
  } | null;
  /** The import that brought this point (null for live uploads, or if the share doesn't show it). */
  import: { id: string; label: string; createdAt: number } | null;
}

export interface PointsResponse {
  trackId: string;
  /** True when these are raw points (`raw=1`, or the track has no processed version yet). */
  raw: boolean;
  /** The processed version served (null for raw points). */
  versionId: string | null;
  /** Processed points carry their state; stationary points sit on their stay's centroid. */
  points: (PointOut & { state?: "moving" | "stationary" })[];
}

/** `GET /points?raw=1&detail=1`: raw points with every field the processing editor shows. */
export interface RawPointOut extends PointOut {
  act: string | null;
  actConf: number | null;
  receivedAt: number | null;
  extra: Record<string, unknown> | null;
}

export interface PointFlagOut {
  ts: number;
  stage: string;
  flag: string;
  detail: Record<string, unknown> | null;
}

export interface RawPointsResponse {
  trackId: string;
  raw: true;
  /** The version the flags come from (the active one unless `version=` was given). */
  versionId: string | null;
  points: RawPointOut[];
  flags: PointFlagOut[];
}

/** `GET /readings?track&from&to` (up to 7 days). */
export interface ReadingsResponse {
  trackId: string;
  readings: DeviceReading[];
}

// ---------- health data (yours only; docs/06-api.md#health-data) ----------

export type HealthSource = "health-connect" | "import";

export interface HealthRecord extends Required<HealthRecordData> {
  id: string;
  source: HealthSource;
}

/** `GET /health-data/summary`: what is stored, per metric and where it came from. */
export interface HealthSummaryRow {
  metric: HealthMetric;
  source: HealthSource;
  origin: string | null;
  records: number;
  /** Values: one per record, or every one in its series. */
  values: number;
  firstTs: number;
  lastTs: number;
}

// ---------- processing (docs/09-processing.md) ----------

export type VersionStatus = "building" | "ready" | "failed" | "superseded";

export interface TrackProcessing {
  /** Stored config: a preset plus only what differs from it. */
  config: ProcessingConfig;
  processingRev: number;
  activeVersionId: string | null;
}

export interface TrackVersion {
  id: string;
  trackId: string;
  status: VersionStatus;
  active: boolean;
  /** "raw" for the placeholder version built before processing existed. */
  pipelineVersion: string;
  processingRev: number;
  config: ProcessingConfig;
  rangeFrom: number | null;
  rangeTo: number | null;
  stats: Record<string, unknown> | null;
  createdAt: number;
  finishedAt: number | null;
}

export interface TrackOverride {
  id: string;
  trackId: string;
  fromTs: number;
  toTs: number;
  action: "exclude" | "include";
  note: string | null;
  createdAt: number;
}

export interface CreateOverrideRequest {
  fromTs: number;
  toTs: number;
  action: "exclude" | "include";
  note?: string | null;
}

export interface LivePosition {
  trackId: string;
  ts: number;
  lat: number;
  lon: number;
  acc: number | null;
  spd: number | null;
  brg: number | null;
  batt: number | null;
}

export type LiveEvent =
  | { type: "position"; data: LivePosition }
  | { type: "version"; data: { trackId: string; versionId: string; status: string } }
  | {
      type: "import";
      data: { importId: string; ownerId: string; status: ImportStatus; progress: ImportProgress | null };
    };

export interface Health {
  ok: boolean;
  db: boolean;
  redis: boolean;
  version: string;
  uptimeS: number;
}

export interface ListResponse<T> {
  items: T[];
}

// ---------- offline sync (places, notes, collections, folders) — docs/06-api.md#sync, docs/adr/0012 ----------

export type SyncEntity = "place" | "note" | "collection" | "folder";

export interface GeoPoint {
  type: "Point";
  coordinates: [number, number]; // [lon, lat]
}

export interface GeoPolygon {
  type: "Polygon";
  coordinates: [number, number][][];
}

export interface PlaceData {
  name: string;
  notes?: string | null;
  geom: GeoPoint | GeoPolygon;
  radiusM?: number | null;
  source?: string;
  externalIds?: Record<string, string> | null;
  collectionIds?: string[];
  /** Pulled only: the web sets it, and a push without it leaves it alone. */
  style?: ItemStyle | null;
}

export interface NoteData {
  ts: number;
  geom: GeoPoint;
  title?: string | null;
  body?: string | null;
  placeId?: string | null;
  collectionIds?: string[];
  /** Pulled only, like PlaceData.style. */
  style?: ItemStyle | null;
}

/** A collection. */
export interface CollectionData {
  name: string;
  color?: string | null;
  /** Default marker for its points (null/absent = dot). */
  icon?: MarkerIcon | null;
  /** Its folder. */
  folderId?: string | null;
  /** Pulled only: description, default style and system role are edited on the web. */
  description?: string | null;
  style?: ItemStyle | null;
  system?: CollectionSystem | null;
}

export interface FolderData {
  name: string;
  color?: string | null;
}

export type SyncData = PlaceData | NoteData | CollectionData | FolderData;

/** A change made on a client (id is a client-generated UUIDv7; updatedAt is the client edit time). */
export interface SyncChangeIn {
  entity: SyncEntity;
  id: string;
  op: "upsert" | "delete";
  updatedAt: number;
  data?: SyncData;
}

/** A row as stored on the server. Deleted rows come back with deletedAt set and data null. */
export interface SyncRow {
  entity: SyncEntity;
  id: string;
  seq: number;
  updatedAt: number;
  deletedAt: number | null;
  data: SyncData | null;
}

export interface SyncPushRequest {
  changes: SyncChangeIn[];
}

export interface SyncPushResult {
  results: { id: string; status: "applied" | "stale" | "rejected"; reason?: string; server?: SyncRow }[];
}

export interface SyncPullResult {
  changes: SyncRow[];
  cursor: number;
  hasMore: boolean;
}

// ---------- imports (docs/08-importers.md) ----------

export type ImportStatus = "uploaded" | "analysing" | "ready" | "running" | "done" | "failed" | "cancelled" | "undone";
export type ImportRecordKind = "points" | "segments" | "activities" | "places" | "features" | "readings" | "health";

/** One field of an importer's options form (rendered generically by the web). */
export interface ImporterOption {
  key: string;
  label: string;
  type: "string" | "number" | "boolean" | "enum";
  values?: { value: string; label: string }[];
  default?: string | number | boolean;
  help?: string;
}

/** Where a user gets the files for an importer. Shown on the Imports page. */
export interface ImporterHowTo {
  /** e.g. "Google Takeout → Location History (Timeline)". */
  source: string;
  /** Which files to upload. */
  files: string;
  notes?: string[];
  /** false = built from documentation only, not yet checked against a real export. */
  verified: boolean;
}

export interface ImporterInfo {
  id: string;
  label: string;
  produces: ImportRecordKind[];
  howTo: ImporterHowTo;
  options: ImporterOption[];
}

/** A device or source found in the files. The user maps each one to a track. */
export interface AnalysisSource {
  key: string;
  label: string;
  suggestedSourceType: TrackSourceType;
  points: number;
  segments?: number;
  activities?: number;
  from: number | null;
  to: number | null;
  /** Set by the server when a track with this origin key already exists. */
  existingTrackId?: string | null;
  /** Days with points, as runs of UTC day numbers [first, last] (for the source timeline). */
  dayRuns?: [number, number][];
  /** Suggested group (see `ImportAnalysis.groups`): sources in one group hand off and can share a track. */
  group?: string;
}

/** A suggested set of sources that follow each other without overlapping (docs/adr/0015). */
export interface SourceGroup {
  id: string;
  label: string;
}

export interface ImportAnalysis {
  sources: AnalysisSource[];
  counts: Partial<Record<ImportRecordKind | "unresolved" | "skipped" | "unattributed", number>>;
  /** Up to ~2,000 [lon, lat] pairs per source for a preview map. */
  sample: { key: string; coords: [number, number][] }[];
  warnings: string[];
  /** Some records have no source of their own (e.g. Semantic segments without a deviceTag). */
  needsDefaultTrack?: boolean;
  groups?: SourceGroup[];
}

/** One importer's share of an upload. */
export interface ImportSection {
  importerId: string;
  files: string[];
  analysis: ImportAnalysis | null;
  error?: string;
}

export type SourceTarget =
  /** `group`: sources (in any section of the run) with the same group id share one new track. */
  | { kind: "new"; name: string; sourceType: TrackSourceType; color?: string; group?: string }
  | { kind: "existing"; trackId: string }
  | { kind: "skip" };

export interface RunSection {
  importerId: string;
  skip?: boolean;
  /** sourceKey → target. Unmapped sources get a new track named after the source. */
  mapping: Record<string, SourceTarget>;
  /** Target for records without a source of their own: never a new track (docs/adr/0016-tracks-hold-points.md). */
  defaultTarget?: Extract<SourceTarget, { kind: "existing" | "skip" }>;
  options: Record<string, string | number | boolean>;
}

export interface RunImportRequest {
  sections: RunSection[];
  /** Only import records in [from, to] (epoch ms). */
  from?: number | null;
  to?: number | null;
}

export interface ImportProgress {
  phase: string;
  section?: string;
  bytesDone?: number;
  bytesTotal?: number;
  rows?: number;
}

export interface ImportStats {
  inserted: Partial<Record<ImportRecordKind, number>>;
  duplicates: Partial<Record<ImportRecordKind, number>>;
  rejected: number;
  rejectedSamples: { reason: string; detail?: string }[];
  unresolved: number;
  unresolvedSamples: { label: string; reason: string }[];
  filtered: number;
  trackIds: string[];
  createdTrackIds: string[];
  durationMs?: number;
}

export interface ImportDto {
  id: string;
  ownerId: string;
  status: ImportStatus;
  files: { name: string; size: number; sha256: string }[];
  sections: ImportSection[];
  run: RunImportRequest | null;
  progress: ImportProgress | null;
  stats: ImportStats | null;
  error: string | null;
  /** Earlier imports that contained a file with the same sha256. */
  duplicateOf: string[];
  /** Files no importer recognised. */
  unrecognised: string[];
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
}

export interface InboxEntry {
  path: string;
  size: number;
  isDir: boolean;
}

// ---------- collections (docs/adr/0018-tracks-and-collections.md) ----------
// Collections and folders sync to phones. A collection's points are places and notes (collection_ids
// membership, so one point can be in several collections); its lines and areas are features that belong to
// it alone. Web edits bump seq, so /sync carries them to phones.

/** Markers for points (places, notes): a dot, a pin, or a coloured disc with a symbol (like My Maps). */
export const MARKER_ICONS = [
  "dot",
  "pin",
  "star",
  "heart",
  "flag",
  "home",
  "work",
  "bed",
  "food",
  "cafe",
  "bar",
  "shop",
  "walk",
  "mountain",
  "tree",
  "camera",
  "museum",
  "plane",
  "train",
  "car",
  "parking",
  "hospital",
  "info",
  "question",
  "square",
] as const;
export type MarkerIcon = (typeof MARKER_ICONS)[number];

/**
 * How a point, line or area is drawn. On a collection it's the default for everything in it; on a
 * place, note or feature it's that item's own style, and anything unset follows its collection.
 */
export interface ItemStyle {
  color?: string;
  /** 0–1. */
  opacity?: number;
  /** Points: marker shape. */
  icon?: MarkerIcon;
  /** Points: marker scale (1 = normal). */
  size?: number;
  /** Lines and outlines: width in pixels. */
  width?: number;
}

/** A collection the app made and relies on. `my-places`: everyone's own places (can't be deleted). */
export type CollectionSystem = "my-places";

export interface Collection {
  id: string;
  name: string;
  description: string | null;
  /** Default colour and marker (these sync to phones). */
  color: string | null;
  icon: MarkerIcon | null;
  /** The rest of the default style: size, opacity, width. */
  style: ItemStyle | null;
  /** Its folder. */
  folderId: string | null;
  folderName: string | null;
  system: CollectionSystem | null;
  placeCount: number;
  noteCount: number;
  lineCount: number;
  areaCount: number;
  /** Made by this import (undoing the import deletes it). */
  importId: string | null;
  createdAt: number;
}

/** A folder of collections (one level). */
export interface Folder {
  id: string;
  name: string;
  color: string | null;
  collectionCount: number;
  placeCount: number;
}

export interface CollectionsResponse {
  folders: Folder[];
  collections: Collection[];
  /** Places by source (`manual`, `kml`, `google-saved`, …), for filters. */
  placeSources: { source: string; count: number }[];
}

// ---------- places, notes, lines & areas (the contents of collections) ----------

/** A place as the collections page lists it. */
export interface PlaceRow {
  id: string;
  name: string;
  notes: string | null;
  lat: number;
  lon: number;
  source: string;
  /** The collections it's in. */
  collectionIds: string[];
  /** When the source says it was saved, reviewed or labelled (null: it doesn't say). */
  ts: number | null;
  /** Its own style (null: it follows its collection). */
  style: ItemStyle | null;
  createdAt: number;
  updatedAt: number;
}

/** One place with everything known about it (the popup's details). */
export interface PlaceDetail extends PlaceRow {
  /** The source's own record, kept whole by the importer. */
  details: Record<string, unknown> | null;
  externalIds: Record<string, string> | null;
}

export interface PlaceListResponse {
  items: PlaceRow[];
  /** Matches before offset/limit. */
  total: number;
}

export interface PlaceListQuery {
  q?: string;
  /** A collection id, or `none` for places in none. */
  collection?: string;
  folder?: string;
  /** `google-visit` (visited places) only appears when asked for here. */
  source?: string;
  offset?: number;
  limit?: number;
}

export interface CreatePlaceRequest {
  name: string;
  notes?: string | null;
  lat: number;
  lon: number;
  collectionIds?: string[];
}

export interface UpdatePlaceRequest {
  name?: string;
  notes?: string | null;
  lat?: number;
  lon?: number;
  /** null: follow its collection again. */
  style?: ItemStyle | null;
}

/** Bulk collection membership: every place gains `add` and loses `remove`. */
export interface PlaceCollectionsRequest {
  placeIds: string[];
  add?: string[];
  remove?: string[];
  /** Don't take anything out of its only collection (those are left as they are, and counted). */
  keepInOne?: boolean;
}

/** What a bulk membership change did: rows changed, and rows left in their only collection. */
export interface MembershipResult {
  updated: number;
  kept: number;
}

/** A note (written on the phone or the web): a point with a time. */
export interface NoteRow {
  id: string;
  title: string | null;
  body: string | null;
  /** When the note is about (the phone sets it when it's written). */
  ts: number;
  lat: number;
  lon: number;
  placeId: string | null;
  /** The collections it's in. */
  collectionIds: string[];
  style: ItemStyle | null;
  createdAt: number;
  updatedAt: number;
}

export interface NoteListResponse {
  items: NoteRow[];
  total: number;
}

export interface NoteListQuery {
  q?: string;
  /** A collection id, or `none` for notes in none. */
  collection?: string;
  folder?: string;
  offset?: number;
  limit?: number;
}

export interface CreateNoteRequest {
  title?: string | null;
  body?: string | null;
  lat: number;
  lon: number;
  /** Defaults to now. */
  ts?: number;
  collectionIds?: string[];
}

export interface UpdateNoteRequest {
  title?: string | null;
  body?: string | null;
  lat?: number;
  lon?: number;
  ts?: number;
  style?: ItemStyle | null;
}

export interface NoteCollectionsRequest {
  noteIds: string[];
  add?: string[];
  remove?: string[];
  keepInOne?: boolean;
}

/** A line or area of a collection. */
export interface FeatureRow {
  id: string;
  collectionId: string;
  kind: "line" | "area" | "point";
  /** GeoJSON geometry type (LineString, MultiPolygon, …). */
  geometryType: string;
  name: string | null;
  /** Everything the source said about it. */
  properties: Record<string, unknown>;
  style: ItemStyle | null;
  /** Lines: length; areas: perimeter. */
  lengthM: number | null;
  /** Areas only. */
  areaM2: number | null;
  /** Bounding box [west, south, east, north], for "show on map". */
  bbox: [number, number, number, number] | null;
  importId: string | null;
  createdAt: number;
}

export interface FeatureListResponse {
  items: FeatureRow[];
  total: number;
}

export interface UpdateFeatureRequest {
  /** Move it to another collection. */
  collectionId?: string;
  style?: ItemStyle | null;
}

/** Set (or with null, clear) the own style of many items at once. */
export interface StyleRequest {
  places?: string[];
  notes?: string[];
  features?: string[];
  style: ItemStyle | null;
}

export interface CreateCollectionRequest {
  name: string;
  folderId?: string | null;
  description?: string | null;
  color?: string | null;
  icon?: MarkerIcon | null;
  /** Default size, opacity and width (colour and icon have their own fields). */
  style?: ItemStyle | null;
}

export type UpdateCollectionRequest = Partial<CreateCollectionRequest>;

export interface FolderRequest {
  name?: string;
  color?: string | null;
}

/** GeoJSON returned by /collections/:id/geojson and /places. */
export interface GeoFeatureCollection {
  type: "FeatureCollection";
  features: {
    type: "Feature";
    id?: string;
    geometry: { type: string; coordinates: unknown };
    properties: Record<string, unknown>;
  }[];
}

export interface SegmentOut {
  id: string;
  trackId: string;
  kind: "stay" | "move";
  startTs: number;
  endTs: number;
  geom: { type: string; coordinates: unknown } | null;
  mode: string | null;
  distanceM: number | null;
  placeName: string | null;
  /** "pipeline" (the active processed version) or "import" (imported visits and trips). */
  source: "pipeline" | "import";
}

export interface DayCount {
  /** YYYY-MM-DD in the viewer's timezone. */
  day: string;
  count: number;
  /** With `byTrack=1`: points per track that day. */
  byTrack?: Record<string, number>;
  distanceM?: number;
}

export type Lod = "hi" | "mid" | "lo";

/** GET /lines: per track, per day, the day's line parts as [lon, lat, t(ms)] vertices. */
export interface LinesResponse {
  lod: Lod;
  /** Vertices are [lon, lat, t], plus the raw point's altitude with `alt=1` (when it has one). */
  tracks: Record<
    string,
    { days: { day: string; parts: ([number, number, number] | [number, number, number, number])[][] }[] }
  >;
}
