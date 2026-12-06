import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DiskLevelTracker, diskLevel, dirStats } from '../src/system/storage.js';

describe('nivel de disco', () => {
  it('amarillo < 20 % libre, rojo < 10 %', () => {
    expect(diskLevel(25, 100)).toBe('ok');
    expect(diskLevel(20, 100)).toBe('ok');
    expect(diskLevel(19.9, 100)).toBe('warn');
    expect(diskLevel(10, 100)).toBe('warn');
    expect(diskLevel(9.9, 100)).toBe('critical');
    expect(diskLevel(0, 0)).toBe('ok'); // unknown size
  });

  it('registra solo cambios; un arranque con disco sano no registra nada', () => {
    const t = new DiskLevelTracker();
    expect(t.update('ok')).toBeNull();
    expect(t.update('ok')).toBeNull();
    expect(t.update('warn')).toEqual({ from: 'ok', to: 'warn' });
    expect(t.update('warn')).toBeNull();
    expect(t.update('critical')).toEqual({ from: 'warn', to: 'critical' });
    expect(t.update('ok')).toEqual({ from: 'critical', to: 'ok' });
    const boot = new DiskLevelTracker();
    expect(boot.update('critical')).toEqual({ from: null, to: 'critical' });
  });
});

describe('dirStats', () => {
  it('suma tamaños recursivamente y encuentra el archivo más antiguo', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vigicast-du-'));
    try {
      fs.mkdirSync(path.join(dir, 'thumbs', 'cam1'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'cam1-a.jpg'), Buffer.alloc(1000));
      fs.writeFileSync(path.join(dir, 'thumbs', 'cam1', 'a.webp'), Buffer.alloc(200));
      const old = new Date('2026-01-01T00:00:00Z');
      fs.utimesSync(path.join(dir, 'cam1-a.jpg'), old, old);
      const s = await dirStats(dir);
      expect(s).toEqual({ bytes: 1200, files: 2, oldest: old.getTime() });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('carpeta inexistente → ceros (volumen de Frigate no montado)', async () => {
    expect(await dirStats(path.join(os.tmpdir(), 'no-existe-vigicast'))).toEqual({
      bytes: 0,
      files: 0,
      oldest: null,
    });
  });
});
