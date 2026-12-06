import fs from 'node:fs';
import path from 'node:path';

export type DiskLevel = 'ok' | 'warn' | 'critical';

/** Free-space thresholds: < 20 % free → warn (yellow), < 10 % → critical (red). */
export const WARN_FREE = 0.2;
export const CRITICAL_FREE = 0.1;

export function diskLevel(freeBytes: number, totalBytes: number): DiskLevel {
  if (!(totalBytes > 0)) return 'ok';
  const r = freeBytes / totalBytes;
  return r < CRITICAL_FREE ? 'critical' : r < WARN_FREE ? 'warn' : 'ok';
}

/**
 * Remembers the last disk level and reports changes (for the audit log). The first sample only
 * reports if it is not ok, so a reboot with a healthy disk writes nothing.
 */
export class DiskLevelTracker {
  private last: DiskLevel | null = null;

  update(level: DiskLevel): { from: DiskLevel | null; to: DiskLevel } | null {
    const from = this.last;
    this.last = level;
    if (from === level) return null;
    if (from === null && level === 'ok') return null;
    return { from, to: level };
  }
}

export interface DirStats {
  bytes: number;
  files: number;
  /** mtime (epoch ms) of the oldest file, null when empty. */
  oldest: number | null;
}

/** Recursive size of a directory (async, does not follow symlinks). Missing dir → zeros. */
export async function dirStats(dir: string): Promise<DirStats> {
  const out: DirStats = { bytes: 0, files: 0, oldest: null };
  const walk = async (d: string): Promise<void> => {
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.isFile()) {
        try {
          const st = await fs.promises.stat(p);
          out.bytes += st.size;
          out.files++;
          if (out.oldest === null || st.mtimeMs < out.oldest) out.oldest = st.mtimeMs;
        } catch {
          /* deleted meanwhile */
        }
      }
    }
  };
  await walk(dir);
  return out;
}

export async function diskUsage(
  dir: string,
): Promise<{ totalBytes: number; freeBytes: number } | null> {
  try {
    const s = await fs.promises.statfs(dir);
    return { totalBytes: s.blocks * s.bsize, freeBytes: s.bavail * s.bsize };
  } catch {
    return null;
  }
}
