/**
 * VigiCast data model.
 *
 * Designed for phases 1-3:
 *  - trigger_sources.type covers frigate | manual (phase 1) and dahua_native | hikvision_isapi |
 *    webhook (phase 2) with a free-form JSON config, so new adapters need no migration.
 *  - playlist_items already carries validity (valid_from/valid_to) and time windows (phase 2).
 *  - rules.mode already accepts 'split'; detection_events has a snapshot column (phase 2).
 *  - screens.power_schedule is consumed by the CEC player-agent (phase 2).
 *  - settings.installationId identifies this appliance for licensing / multi-site (phase 3).
 * All timestamps are epoch milliseconds (INTEGER).
 */
import { sql } from 'drizzle-orm';
import {
  sqliteTable,
  text,
  integer,
  real,
  index,
  primaryKey,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

export type Point = [number, number];
export type RecorderBrand = 'dahua' | 'hikvision' | 'generic';
export type StreamKind = 'main' | 'sub';
export type Role = 'admin' | 'operator';
export type RuleMode = 'full' | 'pip' | 'split';
export type PipPosition = 'tl' | 'tr' | 'bl' | 'br';
export type ViewMode = 'live' | 'annotated';
/** Camera image fit on the TV (see player/layout.js). adapt = PiP frame takes the camera aspect. */
export type FitMode = 'contain' | 'cover' | 'fill' | 'adapt';

/** COCO labels selectable in the panel (person, car, motorcycle, bicycle, truck, bus, dog, cat, bird). */
export const TRACKABLE_LABELS = [
  'person',
  'car',
  'motorcycle',
  'bicycle',
  'truck',
  'bus',
  'dog',
  'cat',
  'bird',
] as const;
export type TrackableLabel = (typeof TRACKABLE_LABELS)[number];

const VEHICLES = new Set(['car', 'motorcycle', 'bicycle', 'truck', 'bus']);
/** Default per-object confidence: person 0.6, vehicles 0.7, animals 0.6. */
export function defaultObjectScore(label: string): number {
  return VEHICLES.has(label) ? 0.7 : 0.6;
}
export interface ScheduleWindow {
  /** 0 = Sunday … 6 = Saturday. Empty = every day. */
  days: number[];
  /** HH:MM local time (installation time zone). from === to means all day. */
  from: string;
  to: string;
}

const now = () => Date.now();

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value', { mode: 'json' }).notNull(),
  updatedAt: integer('updated_at').notNull().$defaultFn(now),
});

export const users = sqliteTable('users', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  username: text('username').notNull().unique(),
  displayName: text('display_name'),
  passwordHash: text('password_hash').notNull(),
  role: text('role').$type<Role>().notNull(),
  /** Phase 2: TOTP 2FA (secret encrypted with the master key). */
  totpSecretEnc: text('totp_secret_enc'),
  totpEnabled: integer('totp_enabled', { mode: 'boolean' }).notNull().default(false),
  disabled: integer('disabled', { mode: 'boolean' }).notNull().default(false),
  createdAt: integer('created_at').notNull().$defaultFn(now),
  lastLoginAt: integer('last_login_at'),
});

export const sessions = sqliteTable(
  'sessions',
  {
    /** sha256 of the session token; the raw token only lives in the cookie. */
    id: text('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: integer('created_at').notNull().$defaultFn(now),
    expiresAt: integer('expires_at').notNull(),
    lastSeenAt: integer('last_seen_at').notNull().$defaultFn(now),
    ip: text('ip'),
    userAgent: text('user_agent'),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

export const auditLog = sqliteTable(
  'audit_log',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    ts: integer('ts').notNull().$defaultFn(now),
    userId: integer('user_id'),
    username: text('username'),
    action: text('action').notNull(),
    entity: text('entity').notNull(),
    entityId: text('entity_id'),
    details: text('details', { mode: 'json' }),
    ip: text('ip'),
  },
  (t) => [index('audit_ts_idx').on(t.ts)],
);

export const recorders = sqliteTable('recorders', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  brand: text('brand').$type<RecorderBrand>().notNull(),
  host: text('host').notNull(),
  rtspPort: integer('rtsp_port').notNull().default(554),
  httpPort: integer('http_port').notNull().default(80),
  useHttps: integer('use_https', { mode: 'boolean' }).notNull().default(false),
  username: text('username').notNull().default(''),
  passwordEnc: text('password_enc'),
  /** Custom RTSP template (mostly for generic brand). Null = brand default. */
  rtspTemplate: text('rtsp_template'),
  model: text('model'),
  channelCount: integer('channel_count'),
  notes: text('notes'),
  createdAt: integer('created_at').notNull().$defaultFn(now),
  updatedAt: integer('updated_at').notNull().$defaultFn(now),
});

export const cameras = sqliteTable('cameras', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  sourceType: text('source_type').$type<'recorder' | 'rtsp'>().notNull(),
  recorderId: integer('recorder_id').references(() => recorders.id, { onDelete: 'restrict' }),
  channel: integer('channel'),
  /** Direct RTSP URLs (may contain credentials) — encrypted. */
  rtspMainEnc: text('rtsp_main_enc'),
  rtspSubEnc: text('rtsp_sub_enc'),
  detectStream: text('detect_stream').$type<StreamKind>().notNull().default('sub'),
  viewStream: text('view_stream').$type<StreamKind>().notNull().default('sub'),
  /** Transcode the view stream to H.264 (needed for H.265 cameras in browsers). */
  viewTranscode: integer('view_transcode', { mode: 'boolean' }).notNull().default(false),
  /** Resolution of the VIEW stream (from "Probe stream"); used by fit "adapt" in live mode. */
  viewWidth: integer('view_width'),
  viewHeight: integer('view_height'),
  detectWidth: integer('detect_width'),
  detectHeight: integer('detect_height'),
  detectFps: integer('detect_fps').notNull().default(5),
  /**
   * COCO labels Frigate detects and draws on this camera (objects.track = this ∪ zone objects).
   * Zone objects define what TRIGGERS; this only defines what is detected/boxed.
   */
  trackObjects: text('track_objects', { mode: 'json' })
    .$type<string[]>()
    .notNull()
    .default(sql`'["person"]'`),
  /**
   * Minimum confidence per tracked label ({ car: 0.75 }); missing labels use
   * defaultObjectScore(). Generates objects.filters.<label>.threshold / min_score.
   */
  objectScores: text('object_scores', { mode: 'json' })
    .$type<Record<string, number>>()
    .notNull()
    .default(sql`'{}'`),
  /** FPS of the annotated (bounding boxes) MJPEG view, 2–10. */
  annotatedFps: integer('annotated_fps').notNull().default(5),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: integer('created_at').notNull().$defaultFn(now),
  updatedAt: integer('updated_at').notNull().$defaultFn(now),
});

export const zones = sqliteTable(
  'zones',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    cameraId: integer('camera_id')
      .notNull()
      .references(() => cameras.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    /** Normalised polygon points (0..1, relative to frame width/height). */
    points: text('points', { mode: 'json' }).$type<Point[]>().notNull(),
    objects: text('objects', { mode: 'json' }).$type<string[]>().notNull(),
    minScore: real('min_score').notNull().default(0.6),
    inertia: integer('inertia').notNull().default(3),
    color: text('color').notNull().default('#22c55e'),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    createdAt: integer('created_at').notNull().$defaultFn(now),
  },
  (t) => [index('zones_camera_idx').on(t.cameraId)],
);

export const motionMasks = sqliteTable('motion_masks', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  cameraId: integer('camera_id')
    .notNull()
    .references(() => cameras.id, { onDelete: 'cascade' }),
  /** Optional: the zone the mask was drawn for (Frigate masks are camera-level). */
  zoneId: integer('zone_id').references(() => zones.id, { onDelete: 'set null' }),
  name: text('name').notNull().default(''),
  points: text('points', { mode: 'json' }).$type<Point[]>().notNull(),
  createdAt: integer('created_at').notNull().$defaultFn(now),
});

export const triggerSources = sqliteTable('trigger_sources', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  /** frigate | manual | dahua_native | hikvision_isapi | webhook */
  type: text('type').notNull(),
  name: text('name').notNull(),
  config: text('config', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
  /** Webhook token hash (phase 2). */
  tokenHash: text('token_hash'),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  createdAt: integer('created_at').notNull().$defaultFn(now),
});

export const playlists = sqliteTable('playlists', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  createdAt: integer('created_at').notNull().$defaultFn(now),
  updatedAt: integer('updated_at').notNull().$defaultFn(now),
});

export const media = sqliteTable('media', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  uuid: text('uuid').notNull().unique(),
  kind: text('kind').$type<'video' | 'image'>().notNull(),
  originalName: text('original_name').notNull(),
  fileName: text('file_name'),
  thumbName: text('thumb_name'),
  mime: text('mime'),
  sizeBytes: integer('size_bytes'),
  durationMs: integer('duration_ms'),
  width: integer('width'),
  height: integer('height'),
  status: text('status').$type<'processing' | 'ready' | 'error'>().notNull(),
  error: text('error'),
  uploadedBy: integer('uploaded_by'),
  createdAt: integer('created_at').notNull().$defaultFn(now),
});

export const playlistItems = sqliteTable(
  'playlist_items',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    playlistId: integer('playlist_id')
      .notNull()
      .references(() => playlists.id, { onDelete: 'cascade' }),
    mediaId: integer('media_id')
      .notNull()
      .references(() => media.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    /** Display time for images (seconds). Null = settings default. */
    durationSeconds: integer('duration_seconds'),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    /** Phase 2: validity and time windows. */
    validFrom: integer('valid_from'),
    validTo: integer('valid_to'),
    timeWindows: text('time_windows', { mode: 'json' }).$type<ScheduleWindow[]>(),
  },
  (t) => [index('playlist_items_pl_idx').on(t.playlistId)],
);

export const screens = sqliteTable(
  'screens',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    name: text('name').notNull(),
    location: text('location'),
    playlistId: integer('playlist_id').references(() => playlists.id, { onDelete: 'set null' }),
    resolution: text('resolution'),
    tokenHash: text('token_hash').notNull(),
    /** Phase 2 (CEC): on/off windows. */
    powerSchedule: text('power_schedule', { mode: 'json' }).$type<ScheduleWindow[]>(),
    pairedAt: integer('paired_at').notNull().$defaultFn(now),
    lastSeenAt: integer('last_seen_at'),
    lastStatus: text('last_status', { mode: 'json' }).$type<Record<string, unknown>>(),
    version: text('version'),
    notes: text('notes'),
  },
  (t) => [uniqueIndex('screens_token_idx').on(t.tokenHash)],
);

export const rules = sqliteTable('rules', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  mode: text('mode').$type<RuleMode>().notNull().default('pip'),
  pipPosition: text('pip_position').$type<PipPosition>().notNull().default('br'),
  /** PiP width as % of the screen width. */
  pipSize: integer('pip_size').notNull().default(35),
  dwellSeconds: integer('dwell_seconds').notNull().default(8),
  cooldownSeconds: integer('cooldown_seconds').notNull().default(0),
  priority: integer('priority').notNull().default(0),
  schedule: text('schedule', { mode: 'json' }).$type<ScheduleWindow[]>(),
  /** Supports {camera} and {site}. Empty string = no banner. */
  bannerText: text('banner_text'),
  sound: text('sound').notNull().default('none'),
  pauseAds: integer('pause_ads', { mode: 'boolean' }).notNull().default(false),
  prewarm: integer('prewarm', { mode: 'boolean' }).notNull().default(true),
  /** Safety cut-off for one activation, in seconds (0 = no limit). */
  maxShowSeconds: integer('max_show_seconds').notNull().default(300),
  /** live = MSE via go2rtc (smooth); annotated = Frigate debug MJPEG with bounding boxes. */
  viewMode: text('view_mode').$type<ViewMode>().notNull().default('live'),
  /** How each camera image fits its frame on the TV. */
  fitMode: text('fit_mode').$type<FitMode>().notNull().default('cover'),
  createdAt: integer('created_at').notNull().$defaultFn(now),
  updatedAt: integer('updated_at').notNull().$defaultFn(now),
});

export const ruleSources = sqliteTable(
  'rule_sources',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    ruleId: integer('rule_id')
      .notNull()
      .references(() => rules.id, { onDelete: 'cascade' }),
    cameraId: integer('camera_id')
      .notNull()
      .references(() => cameras.id, { onDelete: 'cascade' }),
    /** Null = any detection on the camera (whole frame or any zone). */
    zoneId: integer('zone_id').references(() => zones.id, { onDelete: 'cascade' }),
  },
  (t) => [index('rule_sources_rule_idx').on(t.ruleId)],
);

export const ruleScreens = sqliteTable(
  'rule_screens',
  {
    ruleId: integer('rule_id')
      .notNull()
      .references(() => rules.id, { onDelete: 'cascade' }),
    screenId: integer('screen_id')
      .notNull()
      .references(() => screens.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.ruleId, t.screenId] })],
);

export const detectionEvents = sqliteTable(
  'detection_events',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    ts: integer('ts').notNull().$defaultFn(now),
    cameraId: integer('camera_id'),
    zoneId: integer('zone_id'),
    source: text('source').notNull(),
    label: text('label'),
    active: integer('active', { mode: 'boolean' }).notNull(),
    /** Phase 2: snapshot file name. */
    snapshotFile: text('snapshot_file'),
    details: text('details', { mode: 'json' }),
  },
  (t) => [index('detection_events_ts_idx').on(t.ts)],
);

export const frigateConfigVersions = sqliteTable('frigate_config_versions', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  createdAt: integer('created_at').notNull().$defaultFn(now),
  yaml: text('yaml').notNull(),
  status: text('status').$type<'pending' | 'applied' | 'failed' | 'rolled_back'>().notNull(),
  message: text('message'),
  userId: integer('user_id'),
});
