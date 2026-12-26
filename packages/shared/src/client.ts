// Typed fetch client for /api/v1, shared by web and mobile.
import { API_PREFIX, CLIENT_HEADER } from "./constants";
import type { HealthMetric } from "./metrics";
import type {
  ApiErrorBody,
  ApiErrorCode,
  CreateDeviceRequest,
  CreateNoteRequest,
  Collection,
  CollectionsResponse,
  FeatureListResponse,
  FeatureRow,
  Folder,
  NoteListQuery,
  NoteListResponse,
  NoteRow,
  NoteCollectionsRequest,
  StyleRequest,
  MembershipResult,
  UpdateFeatureRequest,
  UpdateNoteRequest,
  CreatePlaceRequest,
  CreateCollectionRequest,
  CreateOverrideRequest,
  CreateDeviceResult,
  CreateUserRequest,
  Device,
  DeviceConfig,
  DeviceConfigResponse,
  DeviceLoginRequest,
  DayCount,
  GeoFeatureCollection,
  HealthRecord,
  HealthSource,
  HealthSummaryRow,
  ImportDto,
  ImporterInfo,
  InboxEntry,
  LinesResponse,
  Lod,
  ListResponse,
  LivePosition,
  LoginRequest,
  MeResponse,
  PairingCode,
  PlaceDetail,
  PlaceListQuery,
  PlaceListResponse,
  PlaceRow,
  PlaceCollectionsRequest,
  PairRequest,
  PairResult,
  PointsResponse,
  ProcessingConfig,
  RawPointsResponse,
  ReadingsResponse,
  RunImportRequest,
  SegmentOut,
  SetupRequest,
  SetupStatus,
  ShareTrackRequest,
  SyncPullResult,
  SyncPushRequest,
  SyncPushResult,
  Track,
  TrackAccessEntry,
  TrackContents,
  PointDetail,
  TrackOverride,
  TrackProcessing,
  TrackVersion,
  UpdateDeviceRequest,
  UpdatePlaceRequest,
  UpdateCollectionRequest,
  FolderRequest,
  UpdateMeRequest,
  UpdateTrackRequest,
  UpdateUserRequest,
  User,
  UserDirectoryEntry,
} from "./types";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ApiErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export interface ApiClientOptions {
  /** Origin of the server, e.g. "https://outside.example.int". Empty for same-origin (web). */
  baseUrl?: string;
  /** Bearer token provider (mobile device token, scripts). */
  token?: () => string | null | undefined;
  /** Identifies the client; the web app sends "web" (CSRF guard). */
  client?: string;
  credentials?: "include" | "omit" | "same-origin";
  fetch?: typeof fetch;
}

type Query = Record<string, string | number | boolean | undefined | null>;

export class ApiClient {
  constructor(private readonly opts: ApiClientOptions = {}) {}

  url(path: string, query?: Query): string {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query ?? {})) {
      if (v !== undefined && v !== null) qs.set(k, String(v));
    }
    const q = qs.toString();
    return `${this.opts.baseUrl ?? ""}${API_PREFIX}${path}${q ? `?${q}` : ""}`;
  }

  async request<T>(method: string, path: string, body?: unknown, query?: Query): Promise<T> {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (this.opts.client) headers[CLIENT_HEADER] = this.opts.client;
    const token = this.opts.token?.();
    if (token) headers.Authorization = `Bearer ${token}`;

    const doFetch = this.opts.fetch ?? fetch;
    const res = await doFetch(this.url(path, query), {
      method,
      headers,
      credentials: this.opts.credentials,
      body: body === undefined ? undefined : JSON.stringify(body),
    });

    if (res.status === 204) return undefined as T;
    const text = await res.text();
    const data: unknown = text ? JSON.parse(text) : undefined;
    if (!res.ok) {
      const err = (data as ApiErrorBody | undefined)?.error;
      throw new ApiError(res.status, err?.code ?? "internal", err?.message ?? res.statusText, err?.details);
    }
    return data as T;
  }

  get = <T>(path: string, query?: Query) => this.request<T>("GET", path, undefined, query);
  post = <T>(path: string, body?: unknown) => this.request<T>("POST", path, body ?? {});
  put = <T>(path: string, body?: unknown) => this.request<T>("PUT", path, body ?? {});
  patch = <T>(path: string, body?: unknown) => this.request<T>("PATCH", path, body ?? {});
  del = <T>(path: string, query?: Query) => this.request<T>("DELETE", path, undefined, query);

  // ---- typed endpoint groups ----

  auth = {
    setupStatus: () => this.get<SetupStatus>("/auth/setup"),
    setup: (b: SetupRequest) => this.post<MeResponse>("/auth/setup", b),
    login: (b: LoginRequest) => this.post<MeResponse>("/auth/login", b),
    logout: () => this.post<void>("/auth/logout"),
    me: () => this.get<MeResponse>("/auth/me"),
    updateMe: (b: UpdateMeRequest) => this.patch<MeResponse>("/auth/me", b),
    changePassword: (b: { currentPassword: string; newPassword: string }) => this.post<void>("/auth/password", b),
    deviceLogin: (b: DeviceLoginRequest) => this.post<PairResult>("/auth/device-login", b),
  };

  users = {
    directory: () => this.get<ListResponse<UserDirectoryEntry>>("/users/directory"),
    list: () => this.get<ListResponse<User>>("/users"),
    create: (b: CreateUserRequest) => this.post<User>("/users", b),
    update: (id: string, b: UpdateUserRequest) => this.patch<User>(`/users/${id}`, b),
    resetPassword: (id: string, password: string) => this.post<void>(`/users/${id}/reset-password`, { password }),
  };

  tracks = {
    list: () => this.get<ListResponse<Track>>("/tracks"),
    get: (id: string) => this.get<Track>(`/tracks/${id}`),
    /** What a track holds: points, visits and trips, days per year, the imports that wrote to it. */
    contents: (id: string) => this.get<TrackContents>(`/tracks/${id}/contents`),
    update: (id: string, b: UpdateTrackRequest) => this.patch<Track>(`/tracks/${id}`, b),
    remove: (id: string, confirm: string) => this.del<void>(`/tracks/${id}`, { confirm }),
    /** Download URL of the track as an Outside track export (`TrackExportFile`). Owner only. */
    exportUrl: (id: string) => this.url(`/tracks/${id}/export`),
    access: (id: string) => this.get<ListResponse<TrackAccessEntry>>(`/tracks/${id}/access`),
    /** Share with a user, or change what their share shows. */
    share: (id: string, b: ShareTrackRequest) => this.put<void>(`/tracks/${id}/access`, b),
    unshare: (id: string, userId: string) => this.del<void>(`/tracks/${id}/access/${userId}`),
    processing: (id: string) => this.get<TrackProcessing>(`/tracks/${id}/processing`),
    /** Saves the config (bumps processing_rev) and queues a full re-run. */
    setProcessing: (id: string, config: ProcessingConfig) =>
      this.put<TrackProcessing>(`/tracks/${id}/processing`, config),
    /** Queue a full re-run now. */
    process: (id: string) => this.post<void>(`/tracks/${id}/process`),
    versions: (id: string) => this.get<ListResponse<TrackVersion>>(`/tracks/${id}/versions`),
    activate: (id: string, versionId: string) =>
      this.post<TrackVersion>(`/tracks/${id}/versions/${versionId}/activate`),
    overrides: (id: string) => this.get<ListResponse<TrackOverride>>(`/tracks/${id}/overrides`),
    addOverride: (id: string, b: CreateOverrideRequest) => this.post<TrackOverride>(`/tracks/${id}/overrides`, b),
    removeOverride: (id: string, overrideId: string) => this.del<void>(`/tracks/${id}/overrides/${overrideId}`),
  };

  devices = {
    list: (userId?: string) => this.get<ListResponse<Device>>("/devices", { userId }),
    /** Creates the device and its track, and returns a first pairing code. */
    create: (b: CreateDeviceRequest) => this.post<CreateDeviceResult>("/devices", b),
    /** New one-time code to pair (or re-pair) a phone to an existing device. */
    pairingCode: (id: string) => this.post<PairingCode>(`/devices/${id}/pairing-code`),
    pair: (b: PairRequest) => this.post<PairResult>("/devices/pair", b),
    update: (id: string, b: UpdateDeviceRequest) => this.patch<Device>(`/devices/${id}`, b),
    revoke: (id: string) => this.post<Device>(`/devices/${id}/revoke`),
    /** Deletes the device; its track and data are kept. */
    remove: (id: string) => this.del<void>(`/devices/${id}`),
  };

  /** The paired phone's own endpoints (the tracker uploads and reports status itself, natively). */
  device = {
    saveConfig: (config: Partial<DeviceConfig>) => this.patch<DeviceConfigResponse>("/device/config", { config }),
  };

  points = (q: { track: string; from: number; to: number; raw?: boolean; version?: string }) =>
    this.get<PointsResponse>("/points", { ...q, raw: q.raw ? 1 : undefined });

  /** Everything known about the point nearest `ts` (within an hour) on a track. */
  pointDetail = (q: { track: string; ts: number }) => this.get<PointDetail>("/points/detail", q);

  /** Raw points with every field, plus the flags a version gave them (the processing editor). */
  rawPoints = (q: { track: string; from: number; to: number; version?: string }) =>
    this.get<RawPointsResponse>("/points", { ...q, raw: 1, detail: 1 });

  /** Phone and watch readings on a track (up to 7 days). */
  readings = (q: { track: string; from: number; to: number }) => this.get<ReadingsResponse>("/readings", q);

  /** Your own health data (never another user's). */
  health = {
    records: (q: { metrics?: HealthMetric[]; from: number; to: number }) =>
      this.get<ListResponse<HealthRecord>>("/health-data", { ...q, metrics: q.metrics?.join(",") }),
    summary: () => this.get<ListResponse<HealthSummaryRow>>("/health-data/summary"),
    /** Deletes one metric from one source and origin (one row of the summary). */
    remove: (q: { metric: HealthMetric; source: HealthSource; origin: string | null }) =>
      this.del<{ deleted: number }>("/health-data", { ...q, origin: q.origin ?? undefined, confirm: 1 }),
  };

  live = {
    current: () => this.get<ListResponse<LivePosition>>("/live"),
    streamUrl: (tracks?: string[]) => this.url("/live/stream", { tracks: tracks?.join(",") }),
  };

  sync = {
    push: (b: SyncPushRequest) => this.post<SyncPushResult>("/sync", b),
    pull: (since: number, limit?: number) => this.get<SyncPullResult>("/sync", { since, limit }),
  };

  importers = () => this.get<ListResponse<ImporterInfo>>("/importers");

  imports = {
    list: () => this.get<ListResponse<ImportDto>>("/imports"),
    /** Uploads go through multipart (see the web's XHR uploader); this is the admin inbox variant. */
    fromInbox: (inboxPath: string) => this.post<ImportDto>("/imports", { inboxPath }),
    inbox: () => this.get<ListResponse<InboxEntry>>("/imports/inbox"),
    run: (id: string, b: RunImportRequest) => this.post<ImportDto>(`/imports/${id}/run`, b),
    /** Stops it; a run takes back what it had written. */
    cancel: (id: string) => this.post<ImportDto>(`/imports/${id}/cancel`),
    /** A cancelled import back to ready, to run again with other choices. */
    retry: (id: string) => this.post<ImportDto>(`/imports/${id}/retry`),
    /** Undo: deletes everything the import wrote. */
    undo: (id: string) => this.del<ImportDto>(`/imports/${id}/data`),
    /** Removes the record (undone, cancelled, or failed before it ran). */
    remove: (id: string) => this.del<void>(`/imports/${id}`),
    uploadUrl: () => this.url("/imports"),
  };

  /** Collections and their folders, with counts. */
  collections = {
    list: () => this.get<CollectionsResponse>("/collections"),
    /** One collection's places, notes, lines and areas, each with its own style where it has one. */
    geojson: (id: string) => this.get<GeoFeatureCollection>(`/collections/${id}/geojson`),
    create: (b: CreateCollectionRequest) => this.post<Collection>("/collections", b),
    update: (id: string, b: UpdateCollectionRequest) => this.patch<Collection>(`/collections/${id}`, b),
    /** The collection goes with its lines and areas; its places and notes stay (in their other collections). */
    remove: (id: string) => this.del<void>(`/collections/${id}`),
    /** Everything in this collection moves to `into`, then this one is deleted. */
    merge: (id: string, into: string) => this.post<Collection>(`/collections/${id}/merge`, { into }),
  };

  /** Folders of collections. */
  folders = {
    create: (b: FolderRequest & { name: string }) => this.post<Folder>("/folders", b),
    update: (id: string, b: FolderRequest) => this.patch<Folder>(`/folders/${id}`, b),
    /** The folder goes; its collections stay, outside any folder. */
    remove: (id: string) => this.del<void>(`/folders/${id}`),
  };

  /** Places in collections. */
  places = {
    /** One place or note as GeoJSON (the map's `?place=` / `?note=`). */
    geojson: (q: { place?: string; note?: string }) => this.get<GeoFeatureCollection>("/places", q),
    list: (q: PlaceListQuery) => this.get<PlaceListResponse>("/places/list", { ...q }),
    get: (id: string) => this.get<PlaceDetail>(`/places/${id}`),
    create: (b: CreatePlaceRequest) => this.post<PlaceRow>("/places", b),
    update: (id: string, b: UpdatePlaceRequest) => this.patch<PlaceRow>(`/places/${id}`, b),
    remove: (id: string) => this.del<void>(`/places/${id}`),
    /** Add places to, or remove them from, collections in bulk. */
    setCollections: (b: PlaceCollectionsRequest) => this.post<MembershipResult>("/places/collections", b),
  };

  notes = {
    list: (q: NoteListQuery) => this.get<NoteListResponse>("/notes/list", { ...q }),
    create: (b: CreateNoteRequest) => this.post<NoteRow>("/notes", b),
    update: (id: string, b: UpdateNoteRequest) => this.patch<NoteRow>(`/notes/${id}`, b),
    remove: (id: string) => this.del<void>(`/notes/${id}`),
    setCollections: (b: NoteCollectionsRequest) => this.post<MembershipResult>("/notes/collections", b),
  };

  /** A collection's lines and areas. */
  features = {
    list: (q: { collection: string; offset?: number; limit?: number }) =>
      this.get<FeatureListResponse>("/features/list", q),
    update: (id: string, b: UpdateFeatureRequest) => this.patch<FeatureRow>(`/features/${id}`, b),
    remove: (id: string) => this.del<void>(`/features/${id}`),
  };

  /** Set or clear the own style of many places, notes and features at once. */
  styles = (b: StyleRequest) => this.post<{ updated: number }>("/styles", b);

  segments = (q: { track: string; from: number; to: number; source?: "imported" | "pipeline" | "all" }) =>
    this.get<ListResponse<SegmentOut>>("/segments", q);

  days = (q: {
    tracks: string[];
    from?: number;
    to?: number;
    limit?: number;
    order?: "asc" | "desc";
    byTrack?: boolean;
  }) =>
    this.get<ListResponse<DayCount>>("/days", { ...q, tracks: q.tracks.join(","), byTrack: q.byTrack ? 1 : undefined });

  lines = (q: {
    tracks: string[];
    from: number;
    to: number;
    lod?: Lod | "auto";
    bbox?: [number, number, number, number];
    /** Add each vertex's altitude (elevation colouring). */
    alt?: boolean;
  }) =>
    this.get<LinesResponse>("/lines", {
      ...q,
      tracks: q.tracks.join(","),
      bbox: q.bbox?.join(","),
      alt: q.alt ? 1 : undefined,
    });

  mapConfig = <T = unknown>() => this.get<T>("/map-config");
}
