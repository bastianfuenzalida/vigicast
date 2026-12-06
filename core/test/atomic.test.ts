import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanupAtomicLeftovers, writeFileAtomic } from '../src/lib/atomic.js';

describe('writeFileAtomic', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vigicast-atomic-'));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('crea, reemplaza y no deja temporales', () => {
    const f = path.join(dir, 'sub', 'config.yml');
    writeFileAtomic(f, 'a: 1\n');
    writeFileAtomic(f, 'a: 2\n');
    expect(fs.readFileSync(f, 'utf8')).toBe('a: 2\n');
    expect(fs.readdirSync(path.dirname(f))).toEqual(['config.yml']);
  });

  it('limpia restos de una escritura interrumpida sin tocar el archivo real', () => {
    const f = path.join(dir, 'config.yml');
    writeFileAtomic(f, 'ok\n');
    fs.writeFileSync(path.join(dir, '.config.yml.tmp-123-456'), 'trunc');
    fs.writeFileSync(path.join(dir, 'other.txt'), 'x');
    cleanupAtomicLeftovers(dir, 'config.yml');
    expect(fs.readdirSync(dir).sort()).toEqual(['config.yml', 'other.txt']);
    expect(fs.readFileSync(f, 'utf8')).toBe('ok\n');
  });

  it('cleanupAtomicLeftovers tolera que la carpeta no exista (primer arranque)', () => {
    expect(() => cleanupAtomicLeftovers(path.join(dir, 'nope'), 'config.yml')).not.toThrow();
  });
});
