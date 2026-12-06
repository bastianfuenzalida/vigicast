import fs from 'node:fs';
import path from 'node:path';

/**
 * Crash-safe file write: data goes to a temporary file in the same directory, is fsync'ed and
 * then renamed over the target (atomic on POSIX). After a power cut the target holds either the
 * old or the new content, never a truncated mix. Used for files read at boot (Frigate
 * config.yml, secret.key): a truncated one would leave a service in a restart loop.
 */
export function writeFileAtomic(file: string, data: string | Buffer, mode = 0o600): void {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(file)}.tmp-${process.pid}-${Date.now()}`);
  const fd = fs.openSync(tmp, 'w', mode);
  try {
    if (typeof data === 'string') fs.writeSync(fd, data);
    else fs.writeSync(fd, data);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  // persist the rename itself (directory entry); not supported on Windows
  if (process.platform !== 'win32') {
    try {
      const dfd = fs.openSync(dir, 'r');
      fs.fsyncSync(dfd);
      fs.closeSync(dfd);
    } catch {
      /* best effort */
    }
  }
}

/** Removes leftovers of interrupted atomic writes (e.g. power cut before the rename). */
export function cleanupAtomicLeftovers(dir: string, baseName: string): void {
  try {
    for (const f of fs.readdirSync(dir)) {
      if (f.startsWith(`.${baseName}.tmp-`)) fs.rmSync(path.join(dir, f), { force: true });
    }
  } catch {
    /* dir may not exist yet */
  }
}
