export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message?: string,
    public details?: unknown,
  ) {
    super(message ?? code);
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  const data = text ? safeJson(text) : null;
  if (!res.ok) {
    const d = (data ?? {}) as { error?: string; message?: string; details?: unknown };
    if (res.status === 401 && path !== '/api/auth/login' && path !== '/api/auth/me') {
      window.dispatchEvent(new CustomEvent('vigicast:unauthorized'));
    }
    throw new ApiError(res.status, d.error ?? `http_${res.status}`, d.message, d.details);
  }
  return data as T;
}

function safeJson(t: string): unknown {
  try {
    return JSON.parse(t);
  } catch {
    return t;
  }
}

export const api = {
  get: <T>(p: string) => request<T>('GET', p),
  post: <T>(p: string, b?: unknown) => request<T>('POST', p, b ?? {}),
  put: <T>(p: string, b?: unknown) => request<T>('PUT', p, b ?? {}),
  del: <T>(p: string) => request<T>('DELETE', p),
};

/** multipart upload with progress (XHR, since fetch has no upload progress). */
export function upload<T>(
  path: string,
  file: File,
  onProgress?: (pct: number) => void,
): { promise: Promise<T>; abort: () => void } {
  const xhr = new XMLHttpRequest();
  const promise = new Promise<T>((resolve, reject) => {
    xhr.open('POST', path);
    xhr.upload.onprogress = (e) =>
      e.lengthComputable && onProgress?.(Math.round((e.loaded / e.total) * 100));
    xhr.onload = () => {
      const data = safeJson(xhr.responseText) as { error?: string; message?: string };
      if (xhr.status >= 200 && xhr.status < 300) resolve(data as T);
      else reject(new ApiError(xhr.status, data?.error ?? `http_${xhr.status}`, data?.message));
    };
    xhr.onerror = () => reject(new ApiError(0, 'network_error'));
    xhr.onabort = () => reject(new ApiError(0, 'aborted'));
    const fd = new FormData();
    fd.append('file', file);
    xhr.send(fd);
  });
  return { promise, abort: () => xhr.abort() };
}

// ------------------------------------------------------------------ types

export type Role = 'admin' | 'operator';
export type Point = [number, number];
export interface ScheduleWindow {
  days: number[];
  from: string;
  to: string;
}

export interface Me {
  id: number;
  username: string;
  displayName: string | null;
  role: Role;
}

export interface PublicInfo {
  productName: string;
  siteName: string;
  primaryColor: string;
  accentColor: string;
  logoUrl: string | null;
  language: 'es' | 'en';
  setupRequired: boolean;
  version: string;
}

export interface Recorder {
  id: number;
  name: string;
  brand: 'dahua' | 'hikvision' | 'generic';
  host: string;
  rtspPort: number;
  httpPort: number;
  useHttps: boolean;
  username: string;
  hasPassword: boolean;
  password: string;
  rtspTemplate: string | null;
  effectiveTemplate: string | null;
  model: string | null;
  channelCount: number | null;
  notes: string | null;
  cameraCount: number;
}

export interface Camera {
  id: number;
  name: string;
  sourceType: 'recorder' | 'rtsp';
  recorderId: number | null;
  channel: number | null;
  detectStream: 'main' | 'sub';
  viewStream: 'main' | 'sub';
  viewTranscode: boolean;
  viewWidth: number | null;
  viewHeight: number | null;
  detectWidth: number | null;
  detectHeight: number | null;
  detectFps: number;
  trackObjects: string[];
  /** Minimum confidence per tracked label; missing = default (person 0.6, vehicles 0.7, animals 0.6). */
  objectScores: Record<string, number>;
  annotatedFps: number;
  /** An enabled rule shows this camera with viewMode "annotated". */
  annotatedInUse: boolean;
  enabled: boolean;
  sortOrder: number;
  urls: { main?: string; sub?: string; detect?: string; view?: string };
  zoneCount: number;
}

export interface Zone {
  id: number;
  cameraId: number;
  name: string;
  points: Point[];
  objects: string[];
  minScore: number;
  inertia: number;
  color: string;
  enabled: boolean;
}

export interface Mask {
  id: number;
  cameraId: number;
  zoneId: number | null;
  name: string;
  points: Point[];
}

export interface Screen {
  id: number;
  name: string;
  location: string | null;
  playlistId: number | null;
  resolution: string | null;
  pairedAt: number;
  lastSeenAt: number | null;
  lastStatus: Record<string, unknown> | null;
  version: string | null;
  notes: string | null;
  runtime: {
    online: boolean;
    ip?: string;
    lastHeartbeat?: number;
    showing?: { cameraIds: number[]; ruleId: number | null } | null;
  };
}

export interface Media {
  id: number;
  kind: 'video' | 'image';
  originalName: string;
  status: 'processing' | 'ready' | 'error';
  error: string | null;
  sizeBytes: number | null;
  durationMs: number | null;
  width: number | null;
  height: number | null;
  url: string | null;
  thumbUrl: string | null;
  createdAt: number;
  usedIn?: number;
}

export interface PlaylistSummary {
  id: number;
  name: string;
  itemCount: number;
  totalMs: number;
  thumbs: (string | null)[];
  screens: { id: number; name: string }[];
}

export interface PlaylistItem {
  id?: number;
  mediaId: number;
  durationSeconds: number | null;
  enabled: boolean;
  media: Media;
}

export interface Rule {
  id: number;
  name: string;
  enabled: boolean;
  mode: 'full' | 'pip' | 'split';
  pipPosition: 'tl' | 'tr' | 'bl' | 'br';
  pipSize: number;
  dwellSeconds: number;
  cooldownSeconds: number;
  priority: number;
  schedule: ScheduleWindow[] | null;
  bannerText: string | null;
  sound: 'none' | 'chime' | 'beep';
  pauseAds: boolean;
  prewarm: boolean;
  /** 0 = no limit. */
  maxShowSeconds: number;
  viewMode: 'live' | 'annotated';
  fitMode: 'contain' | 'cover' | 'fill' | 'adapt';
  sources: { cameraId: number; zoneId: number | null }[];
  screenIds: number[];
}

export interface User {
  id: number;
  username: string;
  displayName: string | null;
  role: Role;
  disabled: boolean;
  lastLoginAt: number | null;
}

export interface Settings {
  siteName: string;
  timezone: string;
  language: 'es' | 'en';
  branding: {
    productName: string;
    primaryColor: string;
    accentColor: string;
    logoFile: string | null;
  };
  detector: { type: string; hwaccel: string; cpuThreads: number };
  retentionDays: number;
  snapshotRetentionDays: number;
  maxContentGb: number;
  maxUploadMb: number;
  defaultImageSeconds: number;
  installationId: string;
  license: { key: string | null };
}

export interface TriggerStatus {
  id: string;
  type: string;
  name: string;
  connected: boolean;
  lastEventAt: number | null;
  error?: string | null;
  details?: Record<string, unknown>;
}

export interface StorageInfo {
  at: number;
  disk: { totalBytes: number; freeBytes: number; level: 'ok' | 'warn' | 'critical' } | null;
  content: { bytes: number; files: number; limitBytes: number | null };
  snapshots: { bytes: number; files: number; oldest: number | null; retentionDays: number } | null;
  detections: { rows: number; oldest: number | null; retentionDays: number };
}

export interface SystemStatus {
  version: string;
  uptimeS: number;
  installationId: string;
  mqtt: {
    connected: boolean;
    downSince: number | null;
    alert: boolean;
    thresholdMs: number;
    error: string | null;
  };
  go2rtc: {
    url: string;
    wsEndpoint: string;
    wsOverride: boolean;
    direct: { ok: boolean; status?: number; error?: string };
    viaFrigate: { ok: boolean; status?: number; error?: string };
  };
  frigate: {
    reachable: boolean;
    version: string | null;
    dirty: boolean;
    blockingErrors: number;
    configModified: boolean;
    apply: { state: string; message?: string; at?: number };
  };
  triggers: TriggerStatus[];
  cameras: {
    id: number;
    name: string;
    enabled: boolean;
    fps: number | null;
    detectionFps: number | null;
  }[];
  screens: { online: number; pendingPairing: number };
  disk: { totalBytes: number; freeBytes: number; level: 'ok' | 'warn' | 'critical' } | null;
  storage: StorageInfo;
  license: { state: string; enforced: boolean; reason?: string; payload?: { licensee?: string } };
}
