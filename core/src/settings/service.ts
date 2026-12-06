import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { DB } from '../db/client.js';
import { settings as settingsTable } from '../db/schema.js';
import type { Bus } from '../lib/bus.js';
import { isValidTimeZone } from '../lib/schedule.js';

export const detectorTypes = [
  'cpu',
  'openvino_cpu',
  'openvino_gpu',
  'coral_usb',
  'coral_pci',
] as const;
export type DetectorType = (typeof detectorTypes)[number];

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);

export const settingsSchema = z.object({
  setupCompleted: z.boolean(),
  installationId: z.string(),
  siteName: z.string().min(1).max(100),
  timezone: z.string().refine(isValidTimeZone, 'invalid_timezone'),
  language: z.enum(['es', 'en']),
  branding: z.object({
    productName: z.string().min(1).max(60),
    primaryColor: hex,
    accentColor: hex,
    /** File name inside DATA_DIR/branding (served at /branding/<file>). */
    logoFile: z.string().nullable(),
  }),
  detector: z.object({
    type: z.enum(detectorTypes),
    /** ffmpeg hardware decoding preset for Frigate. */
    hwaccel: z.enum(['none', 'vaapi', 'qsv', 'rpi']),
    cpuThreads: z.number().int().min(1).max(16),
  }),
  retentionDays: z.number().int().min(1).max(365),
  /** Frigate snapshot retention (days, fractional allowed). */
  snapshotRetentionDays: z.number().min(0.25).max(365),
  /** Total size limit for uploaded content (GB). 0 = no limit. */
  maxContentGb: z.number().min(0).max(10_000),
  maxUploadMb: z.number().int().min(1).max(10_000),
  defaultImageSeconds: z.number().int().min(1).max(3600),
  license: z.object({ key: z.string().nullable() }),
});

export type AppSettings = z.infer<typeof settingsSchema>;

export const defaultSettings = (): AppSettings => ({
  setupCompleted: false,
  installationId: randomUUID(),
  siteName: 'Mi local',
  timezone: 'America/Santiago',
  language: 'es',
  branding: {
    productName: 'VigiCast',
    primaryColor: '#0f766e',
    accentColor: '#f59e0b',
    logoFile: null,
  },
  detector: { type: 'cpu', hwaccel: 'none', cpuThreads: 3 },
  retentionDays: 7,
  snapshotRetentionDays: 3,
  maxContentGb: 20,
  maxUploadMb: 500,
  defaultImageSeconds: 10,
  license: { key: null },
});

type Patch = {
  [K in keyof AppSettings]?: AppSettings[K] extends object
    ? Partial<AppSettings[K]>
    : AppSettings[K];
};

export class SettingsService {
  private cache: AppSettings;

  constructor(
    private readonly db: DB,
    private readonly bus: Bus,
    defaults: Partial<AppSettings> = {},
  ) {
    const base = { ...defaultSettings(), ...defaults };
    const rows = db.select().from(settingsTable).all();
    const stored = Object.fromEntries(rows.map((r) => [r.key, r.value])) as Partial<AppSettings>;
    const merged: Record<string, unknown> = { ...base };
    for (const [k, v] of Object.entries(stored)) {
      const def = (base as Record<string, unknown>)[k];
      merged[k] =
        def && typeof def === 'object' && !Array.isArray(def) && v && typeof v === 'object'
          ? { ...def, ...v }
          : v;
    }
    const parsed = settingsSchema.safeParse(merged);
    this.cache = parsed.success ? parsed.data : base;
    if (!stored.installationId) this.write({ installationId: this.cache.installationId });
  }

  get(): AppSettings {
    return this.cache;
  }

  /** Validates and persists a partial update (nested objects are merged one level deep). */
  update(patch: Patch): AppSettings {
    const next: Record<string, unknown> = { ...this.cache };
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) continue;
      const cur = (this.cache as Record<string, unknown>)[k];
      next[k] =
        cur && typeof cur === 'object' && !Array.isArray(cur) && v && typeof v === 'object'
          ? { ...cur, ...v }
          : v;
    }
    const parsed = settingsSchema.parse(next);
    const changed: Partial<AppSettings> = {};
    for (const k of Object.keys(patch) as (keyof AppSettings)[]) {
      (changed as Record<string, unknown>)[k] = parsed[k];
    }
    this.cache = parsed;
    this.write(changed);
    this.bus.emit('settings:changed');
    return parsed;
  }

  private write(values: Partial<AppSettings>) {
    const ts = Date.now();
    for (const [key, value] of Object.entries(values)) {
      this.db
        .insert(settingsTable)
        .values({ key, value, updatedAt: ts })
        .onConflictDoUpdate({ target: settingsTable.key, set: { value, updatedAt: ts } })
        .run();
    }
  }
}
