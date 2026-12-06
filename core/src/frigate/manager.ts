import { desc, eq } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Logger } from 'pino';
import { cleanupAtomicLeftovers, writeFileAtomic } from '../lib/atomic.js';
import type { DB } from '../db/client.js';
import { frigateConfigVersions, motionMasks, recorders, zones } from '../db/schema.js';
import type { CameraService, RecorderRow } from '../cameras/service.js';
import { maskUrl } from '../lib/crypto.js';
import type { SettingsService } from '../settings/service.js';
import {
  FrigateConfigError,
  effectiveDetectFps,
  generateFrigateConfig,
  missingDetectSize,
  type FrigateCameraInput,
  type FrigateGenInput,
} from './generator.js';

export type ApplyState = 'idle' | 'applying' | 'applied' | 'failed' | 'rolled_back';

export interface FrigateManagerOptions {
  frigateUrl: string;
  configDir: string;
  mqttUrl: string;
  mqttTopicPrefix: string;
  mqttWithCredentials: boolean;
  configVersion: string;
  applyTimeoutS: number;
}

export interface GeneratedConfig {
  /** Null when there are blocking errors. */
  yaml: string | null;
  /** Cameras skipped (e.g. missing URL). */
  warnings: { cameraId: number; error: string }[];
  /** Blocking problems: the config cannot be applied until fixed. */
  errors: { cameraId: number; error: string }[];
  /** Non-blocking adjustments (e.g. detect.fps raised for the annotated view → more CPU). */
  notices: { cameraId: number; notice: string; from?: number; to?: number }[];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export class FrigateManager {
  private state: { state: ApplyState; message?: string; at?: number } = { state: 'idle' };

  constructor(
    private readonly db: DB,
    private readonly cameras: CameraService,
    private readonly settings: SettingsService,
    private readonly opts: FrigateManagerOptions,
    private readonly log: Logger,
  ) {}

  get configFile() {
    return path.join(this.opts.configDir, 'config.yml');
  }

  /** Builds the generator input from the DB. With masked=true, credentials are hidden (for previews). */
  buildInput(masked = false): { input: FrigateGenInput; warnings: GeneratedConfig['warnings'] } {
    const s = this.settings.get();
    const recs = new Map<number, RecorderRow>(
      this.db
        .select()
        .from(recorders)
        .all()
        .map((r) => [r.id, r]),
    );
    const allZones = this.db.select().from(zones).all();
    const allMasks = this.db.select().from(motionMasks).all();
    const warnings: GeneratedConfig['warnings'] = [];
    const cams: FrigateCameraInput[] = [];
    const annotated = this.cameras.annotatedInUseIds();
    for (const cam of this.cameras.list()) {
      if (!cam.enabled) continue;
      let urls;
      try {
        urls = this.cameras.resolveUrls(cam, recs);
      } catch (e) {
        warnings.push({ cameraId: cam.id, error: (e as Error).message });
        continue;
      }
      const m = masked ? maskUrl : (u: string) => u;
      cams.push({
        id: cam.id,
        name: cam.name,
        detectUrl: m(urls.detect),
        viewUrl: m(urls.view),
        viewTranscode: cam.viewTranscode,
        detect: { width: cam.detectWidth, height: cam.detectHeight, fps: cam.detectFps },
        zones: allZones.filter((z) => z.cameraId === cam.id),
        masks: allMasks.filter((mk) => mk.cameraId === cam.id),
        trackObjects: cam.trackObjects,
        annotatedFps: cam.annotatedFps,
        annotatedInUse: annotated.has(cam.id),
        objectScores: cam.objectScores,
      });
    }
    const mq = new URL(this.opts.mqttUrl);
    return {
      warnings,
      input: {
        mqtt: {
          host: mq.hostname,
          port: Number(mq.port || 1883),
          topicPrefix: this.opts.mqttTopicPrefix,
          withCredentials: this.opts.mqttWithCredentials,
        },
        detector: s.detector,
        snapshotsRetainDays: s.retentionDays,
        configVersion: this.opts.configVersion,
        cameras: cams,
      },
    };
  }

  generate(masked = false): GeneratedConfig {
    const { input, warnings } = this.buildInput(masked);
    const notices: GeneratedConfig['notices'] = input.cameras
      .filter((c) => effectiveDetectFps(c) > c.detect.fps)
      .map((c) => ({
        cameraId: c.id,
        notice: 'detect_fps_raised',
        from: c.detect.fps,
        to: effectiveDetectFps(c),
      }));
    const errors = missingDetectSize(input.cameras).map((c) => ({
      cameraId: c.id,
      error: 'detect_size_missing',
    }));
    if (errors.length) return { yaml: null, warnings, errors, notices };
    try {
      return { yaml: generateFrigateConfig(input), warnings, errors, notices };
    } catch (e) {
      if (e instanceof FrigateConfigError) {
        return {
          yaml: null,
          warnings,
          notices,
          errors: e.cameras.map((c) => ({ cameraId: c.id, error: e.code })),
        };
      }
      throw e;
    }
  }

  lastApplied() {
    return this.db
      .select()
      .from(frigateConfigVersions)
      .where(eq(frigateConfigVersions.status, 'applied'))
      .orderBy(desc(frigateConfigVersions.id))
      .get();
  }

  /** True when the DB has changes not yet applied to Frigate (or it cannot be generated). */
  isDirty(): boolean {
    const last = this.lastApplied();
    const { yaml } = this.generate();
    return !last || yaml === null || last.yaml !== yaml;
  }

  /**
   * Detects Frigate rewriting config.yml (its in-place schema migration): the file on disk no
   * longer matches what VigiCast last applied. Usually means FRIGATE_CONFIG_VERSION is stale.
   */
  configDrift(): { modified: boolean; expectedHash: string | null; actualHash: string | null } {
    const last = this.lastApplied();
    const actual = fs.existsSync(this.configFile) ? fs.readFileSync(this.configFile, 'utf8') : null;
    const expectedHash = last ? sha256(last.yaml) : null;
    const actualHash = actual === null ? null : sha256(actual);
    return {
      modified: !!expectedHash && !!actualHash && expectedHash !== actualHash,
      expectedHash,
      actualHash,
    };
  }

  applyState() {
    return this.state;
  }

  /** First boot: write a config so Frigate can start, without restarting anything. */
  ensureInitialConfig() {
    // leftovers of a write interrupted by a power cut (the real file is intact: see atomic.ts)
    cleanupAtomicLeftovers(this.opts.configDir, 'config.yml');
    cleanupAtomicLeftovers(this.opts.configDir, 'config.backup.yml');
    if (fs.existsSync(this.configFile) && fs.statSync(this.configFile).size > 0) return;
    // If cameras are not ready yet (e.g. missing detect size) start Frigate with the placeholder.
    const yaml =
      this.generate().yaml ?? generateFrigateConfig({ ...this.buildInput().input, cameras: [] });
    writeFileAtomic(this.configFile, yaml, 0o600);
    this.db
      .insert(frigateConfigVersions)
      .values({ yaml, status: 'applied', message: 'initial' })
      .run();
    this.log.info({ file: this.configFile }, 'Wrote initial Frigate config');
  }

  async version(): Promise<string | null> {
    try {
      const res = await fetch(`${this.opts.frigateUrl}/api/version`, {
        signal: AbortSignal.timeout(3000),
      });
      return res.ok ? (await res.text()).trim() : null;
    } catch {
      return null;
    }
  }

  async stats(): Promise<Record<string, unknown> | null> {
    try {
      const res = await fetch(`${this.opts.frigateUrl}/api/stats`, {
        signal: AbortSignal.timeout(3000),
      });
      return res.ok ? ((await res.json()) as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }

  /**
   * Applies the generated config: saves it through Frigate's API (which validates and restarts),
   * waits up to applyTimeoutS for Frigate to come back and rolls back to the previous file if not.
   * Runs in background; poll applyState().
   */
  startApply(userId: number | null): { started: boolean; errors?: GeneratedConfig['errors'] } {
    if (this.state.state === 'applying') return { started: false };
    const { errors } = this.generate();
    if (errors.length) return { started: false, errors };
    this.state = { state: 'applying', at: Date.now() };
    this.apply(userId).catch((e) => {
      this.log.error({ err: e }, 'Frigate apply crashed');
      this.state = { state: 'failed', message: (e as Error).message, at: Date.now() };
    });
    return { started: true };
  }

  private async apply(userId: number | null) {
    const { yaml, errors } = this.generate();
    if (yaml === null) {
      this.state = {
        state: 'failed',
        message: errors.map((e) => e.error).join(', '),
        at: Date.now(),
      };
      return;
    }
    const previous = fs.existsSync(this.configFile)
      ? fs.readFileSync(this.configFile, 'utf8')
      : null;
    if (previous !== null) {
      writeFileAtomic(path.join(this.opts.configDir, 'config.backup.yml'), previous, 0o600);
    }
    const row = this.db
      .insert(frigateConfigVersions)
      .values({ yaml, status: 'pending', userId })
      .returning()
      .get();
    const finish = (status: 'applied' | 'failed' | 'rolled_back', message?: string) => {
      this.db
        .update(frigateConfigVersions)
        .set({ status, message })
        .where(eq(frigateConfigVersions.id, row.id))
        .run();
      this.state = { state: status, message, at: Date.now() };
      this.log.info({ status, message }, 'Frigate apply finished');
    };

    let savedViaApi = false;
    try {
      const res = await fetch(`${this.opts.frigateUrl}/api/config/save?save_option=restart`, {
        method: 'POST',
        headers: { 'content-type': 'text/plain' },
        body: yaml,
        signal: AbortSignal.timeout(20_000),
      });
      if (res.status >= 400 && res.status < 500) {
        const body = await res.text();
        let msg = body;
        try {
          msg = (JSON.parse(body) as { message?: string }).message ?? body;
        } catch {
          /* plain text */
        }
        return finish('failed', `Frigate rechazó la configuración: ${msg.slice(0, 500)}`);
      }
      savedViaApi = res.ok;
    } catch (e) {
      this.log.warn(
        { err: (e as Error).message },
        'Frigate API unreachable, writing config file directly',
      );
    }
    if (!savedViaApi) {
      // Frigate is down or the API failed: write the file; the container restart policy picks it up.
      writeFileAtomic(this.configFile, yaml, 0o600);
      await fetch(`${this.opts.frigateUrl}/api/restart`, {
        method: 'POST',
        signal: AbortSignal.timeout(5000),
      }).catch(() => undefined);
    }

    await sleep(8000);
    const deadline = Date.now() + this.opts.applyTimeoutS * 1000;
    while (Date.now() < deadline) {
      if (await this.version()) {
        // Give Frigate a moment to finish any in-place migration, then compare hashes.
        await sleep(3000);
        const actual = fs.existsSync(this.configFile)
          ? fs.readFileSync(this.configFile, 'utf8')
          : null;
        if (actual !== null && sha256(actual) !== sha256(yaml)) {
          this.log.warn('Frigate rewrote config.yml after start (schema migration?)');
          return finish(
            'applied',
            'config_modified_by_frigate: Frigate modificó el config: revisar FRIGATE_CONFIG_VERSION',
          );
        }
        return finish('applied');
      }
      await sleep(2000);
    }

    if (previous !== null) {
      writeFileAtomic(this.configFile, previous, 0o600);
      await fetch(`${this.opts.frigateUrl}/api/restart`, {
        method: 'POST',
        signal: AbortSignal.timeout(5000),
      }).catch(() => undefined);
      return finish(
        'rolled_back',
        `Frigate no respondió en ${this.opts.applyTimeoutS} s; se restauró la configuración anterior`,
      );
    }
    return finish('failed', `Frigate no respondió en ${this.opts.applyTimeoutS} s`);
  }
}
