// Typed fetch client for /api/v1, shared by web and mobile.
import { API_PREFIX, CLIENT_HEADER } from "./constants";
import type {
  AddMapItemRequest,
  ApiErrorBody,
  ApiErrorCode,
  CreateDeviceRequest,
  CreateMapRequest,
  CreatePlaceRequest,
  CreateTagRequest,
  CreateOverrideRequest,
  CreateDeviceResult,
  CreateTrackRequest,
  CreateUserRequest,
  Device,
  DeviceConfig,
  DeviceConfigResponse,
  DeviceLoginRequest,
  DeviceStatus,
  DayCount,
  GeoFeatureCollection,
  Health,
  ImportDto,
  ImporterInfo,
  InboxEntry,
  IngestBatch,
  IngestResult,
  LibraryResponse,
  LibraryTag,
  LibraryTagGroup,
  LinesResponse,
  Lod,
  ListResponse,
  LivePosition,
  LoginRequest,
  MapDetail,
  MapItem,
  MapSummary,
  MeResponse,
  PairingCode,
  PlaceDetail,
  PlaceListQuery,
  PlaceListResponse,
  PlaceRow,
  PlaceTagsRequest,
  PairRequest,
  PairResult,
  PointsResponse,
  ProcessingConfig,
  RawPointsResponse,
  RunImportRequest,
  SegmentOut,
  SetupRequest,
  SetupStatus,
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
  UpdateMapItemRequest,
  UpdateMapRequest,
  UpdatePlaceRequest,
  UpdateTagRequest,
  TagGroupRequest,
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

  health = () => this.get<Health>("/health");

  auth = {
    setupStatus: () => this.get<SetupStatus>("/auth/setup"),
    setup: (b: SetupRequest) => this.post<MeResponse>("/auth/setup", b),
    login: (b: LoginRequest) => this.post<MeResponse>("/auth/login", b),
    logout: () => this.post<void>("/auth/logout"),
    me: () => this.get<MeResponse>("/auth/me"),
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
    create: (b: CreateTrackRequest) => this.post<Track>("/tracks", b),
    update: (id: string, b: UpdateTrackRequest) => this.patch<Track>(`/tracks/${id}`, b),
    remove: (id: string, confirm: string) => this.del<void>(`/tracks/${id}`, { confirm }),
    access: (id: string) => this.get<ListResponse<TrackAccessEntry>>(`/tracks/${id}/access`),
    setAccess: (id: string, userId: string, access: "read" | "write" | null) =>
      this.put<void>(`/tracks/${id}/access`, { userId, access }),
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

  device = {
    config: () => this.get<DeviceConfigResponse>("/device/config"),
    saveConfig: (config: Partial<DeviceConfig>) => this.patch<DeviceConfigResponse>("/device/config", { config }),
    heartbeat: (b: DeviceStatus) => this.post<void>("/device/heartbeat", b),
  };

  ingest = (b: IngestBatch) => this.post<IngestResult>("/ingest/points", b);

  points = (q: { track: string; from: number; to: number; raw?: boolean; version?: string }) =>
    this.get<PointsResponse>("/points", { ...q, raw: q.raw ? 1 : undefined });

  /** Everything known about the point nearest `ts` (within an hour) on a track. */
  pointDetail = (q: { track: string; ts: number }) => this.get<PointDetail>("/points/detail", q);

  /** Raw points with every field, plus the flags a version gave them (the processing editor). */
  rawPoints = (q: { track: string; from: number; to: number; version?: string }) =>
    this.get<RawPointsResponse>("/points", { ...q, raw: 1, detail: 1 });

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
    get: (id: string) => this.get<ImportDto>(`/imports/${id}`),
    /** Uploads go through multipart (see the web's XHR uploader); this is the admin inbox variant. */
    fromInbox: (inboxPath: string) => this.post<ImportDto>("/imports", { inboxPath }),
    inbox: () => this.get<ListResponse<InboxEntry>>("/imports/inbox"),
    run: (id: string, b: RunImportRequest) => this.post<ImportDto>(`/imports/${id}/run`, b),
    cancel: (id: string) => this.post<ImportDto>(`/imports/${id}/cancel`),
    /** Undo: deletes everything the import wrote. */
    undo: (id: string) => this.del<ImportDto>(`/imports/${id}/data`),
    uploadUrl: () => this.url("/imports"),
  };

  maps = {
    list: () => this.get<ListResponse<MapSummary>>("/maps"),
    get: (id: string) => this.get<MapDetail>(`/maps/${id}`),
    create: (b: CreateMapRequest) => this.post<MapDetail>("/maps", b),
    update: (id: string, b: UpdateMapRequest) => this.patch<MapDetail>(`/maps/${id}`, b),
    remove: (id: string) => this.del<void>(`/maps/${id}`),
    addItem: (id: string, b: AddMapItemRequest) => this.post<MapItem>(`/maps/${id}/items`, b),
    updateItem: (id: string, itemId: string, b: UpdateMapItemRequest) =>
      this.patch<MapItem>(`/maps/${id}/items/${itemId}`, b),
    removeItem: (id: string, itemId: string) => this.del<void>(`/maps/${id}/items/${itemId}`),
  };

  library = () => this.get<LibraryResponse>("/library");

  layerFeatures = (id: string) => this.get<GeoFeatureCollection>(`/layers/${id}/features`);

  places = (q: { tag?: string; tagGroup?: string; source?: string; own?: boolean; place?: string }) =>
    this.get<GeoFeatureCollection>("/places", { ...q, own: q.own ? 1 : undefined });

  /** Places & lists management (the map's GeoJSON stays `places`). */
  managePlaces = {
    list: (q: PlaceListQuery) => this.get<PlaceListResponse>("/places/list", { ...q }),
    get: (id: string) => this.get<PlaceDetail>(`/places/${id}`),
    create: (b: CreatePlaceRequest) => this.post<PlaceRow>("/places", b),
    update: (id: string, b: UpdatePlaceRequest) => this.patch<PlaceRow>(`/places/${id}`, b),
    remove: (id: string) => this.del<void>(`/places/${id}`),
    /** Add places to, or remove them from, lists in bulk. */
    setTags: (b: PlaceTagsRequest) => this.post<{ updated: number }>("/places/tags", b),
  };

  tags = {
    create: (b: CreateTagRequest) => this.post<LibraryTag>("/tags", b),
    update: (id: string, b: UpdateTagRequest) => this.patch<LibraryTag>(`/tags/${id}`, b),
    /** The list goes; its places stay (and keep their other lists). */
    remove: (id: string) => this.del<void>(`/tags/${id}`),
    /** Every place in this list moves to `into`, then this list is deleted. */
    merge: (id: string, into: string) => this.post<LibraryTag>(`/tags/${id}/merge`, { into }),
  };

  tagGroups = {
    create: (b: TagGroupRequest & { name: string }) => this.post<LibraryTagGroup>("/tag-groups", b),
    update: (id: string, b: TagGroupRequest) => this.patch<LibraryTagGroup>(`/tag-groups/${id}`, b),
    /** The group goes; its lists stay, ungrouped. */
    remove: (id: string) => this.del<void>(`/tag-groups/${id}`),
  };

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
