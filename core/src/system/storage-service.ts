import { count, min, ne, sum } from 'drizzle-orm';
import fs from 'node:fs';
import path from 'node:path';
import type { Logger } from 'pino';
import { audit } from '../auth/audit.js';
import type { DB } from '../db/client.js';
import { detectionEvents, media } from '../db/schema.js';
import type { SettingsService } from '../settings/service.js';
import {
  DiskLevelTracker,
  diskLevel,
  diskUsage,
  dirStats,
  type DirStats,
  type DiskLevel,
} from './storage.js';

export interface StorageSnapshot {
  at: number;
  disk: { totalBytes: number; freeBytes: number; level: DiskLevel } | null;
  content: { bytes: number; files: number; limitBytes: number | null };
  /** Frigate snapshots (clips dir), null when the volume is not mounted in core. */
  snapshots: (DirStats & { retentionDays: number }) | null;
  detections: { rows: number; oldest: number | null; retentionDays: number };
}

/**
 * Disk / content / snapshot usage, refreshed every 5 minutes (the snapshot walk can touch
 * thousands of files, so requests read the cached value). Disk level changes go to the audit log.
 */
export class StorageService {
  private cache: StorageSnapshot | null = null;
  private tracker = new DiskLevelTracker();
  private running: Promise<StorageSnapshot> | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly db: DB,
    private readonly settings: SettingsService,
    private readonly dataDir: string,
    private readonly frigateMediaDir: string,
    private readonly log: Logger,
  ) {}

  start(intervalMs = 5 * 60_000) {
    void this.refresh();
    this.timer = setInterval(() => void this.refresh(), intervalMs);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  get(): StorageSnapshot | null {
    return this.cache;
  }

  /** Bytes of uploaded content counted against maxContentGb (everything not failed). */
  contentBytes(): number {
    const r = this.db
      .select({ bytes: sum(media.sizeBytes), n: count() })
      .from(media)
      .where(ne(media.status, 'error'))
      .get();
    return Number(r?.bytes ?? 0);
  }

  refresh(): Promise<StorageSnapshot> {
    if (!this.running) {
      this.running = this.compute().finally(() => {
        this.running = null;
      });
    }
    return this.running;
  }

  private async compute(): Promise<StorageSnapshot> {
    const s = this.settings.get();
    const [disk, clips] = await Promise.all([
      diskUsage(this.dataDir),
      dirStats(path.join(this.frigateMediaDir, 'clips')),
    ]);
    const mediaRow = this.db
      .select({ bytes: sum(media.sizeBytes), n: count() })
      .from(media)
      .where(ne(media.status, 'error'))
      .get();
    const det = this.db
      .select({ n: count(), oldest: min(detectionEvents.ts) })
      .from(detectionEvents)
      .get();
    const level = disk ? diskLevel(disk.freeBytes, disk.totalBytes) : null;
    const snap: StorageSnapshot = {
      at: Date.now(),
      disk: disk && level ? { ...disk, level } : null,
      content: {
        bytes: Number(mediaRow?.bytes ?? 0),
        files: mediaRow?.n ?? 0,
        limitBytes: s.maxContentGb > 0 ? s.maxContentGb * 1024 ** 3 : null,
      },
      snapshots: (await exists(this.frigateMediaDir))
        ? { ...clips, retentionDays: s.snapshotRetentionDays }
        : null,
      detections: {
        rows: det?.n ?? 0,
        oldest: det?.oldest ?? null,
        retentionDays: s.retentionDays,
      },
    };
    if (disk && level) {
      const change = this.tracker.update(level);
      if (change) {
        const pctFree = Math.round((disk.freeBytes / disk.totalBytes) * 1000) / 10;
        const action =
          change.to === 'ok' ? 'disk_ok' : change.to === 'warn' ? 'disk_warning' : 'disk_critical';
        (change.to === 'ok' ? this.log.info : this.log.warn).call(
          this.log,
          { pctFree },
          `Disk level ${change.to}`,
        );
        audit(this.db, null, action, 'system', null, {
          pctFree,
          freeGb: Math.round((disk.freeBytes / 1024 ** 3) * 10) / 10,
          from: change.from,
        });
      }
    }
    this.cache = snap;
    return snap;
  }
}

async function exists(p: string) {
  try {
    await fs.promises.access(p);
    return true;
  } catch {
    return false;
  }
}
