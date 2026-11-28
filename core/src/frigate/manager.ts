import { desc, eq } from 'drizzle-orm';
import fs from 'node:fs';
import path from 'node:path';
import type { Logger } from 'pino';
import type { DB } from '../db/client.js';
import { frigateConfigVersions, motionMasks, recorders, zones } from '../db/schema.js';
import type { CameraService, RecorderRow } from '../cameras/service.js';
import { maskUrl } from '../lib/crypto.js';
import type { SettingsService } from '../settings/service.js';
import {
  generateFrigateConfig,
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
  yaml: string;
  warnings: { cameraId: number; error: string }[];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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
    return { yaml: generateFrigateConfig(input), warnings };
  }

  lastApplied() {
    return this.db
      .select()
      .from(frigateConfigVersions)
      .where(eq(frigateConfigVersions.status, 'applied'))
      .orderBy(desc(frigateConfigVersions.id))
      .get();
  }

  /** True when the DB has changes not yet applied to Frigate. */
  isDirty(): boolean {
    const last = this.lastApplied();
    return !last || last.yaml !== this.generate().yaml;
  }

  applyState() {
    return this.state;
  }

  /** First boot: write a config so Frigate can start, without restarting anything. */
  ensureInitialConfig() {
    if (fs.existsSync(this.configFile)) return;
    fs.mkdirSync(this.opts.configDir, { recursive: true });
    const { yaml } = this.generate();
    fs.writeFileSync(this.configFile, yaml, { mode: 0o600 });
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
  startApply(userId: number | null): { started: boolean } {
    if (this.state.state === 'applying') return { started: false };
    this.state = { state: 'applying', at: Date.now() };
    this.apply(userId).catch((e) => {
      this.log.error({ err: e }, 'Frigate apply crashed');
      this.state = { state: 'failed', message: (e as Error).message, at: Date.now() };
    });
    return { started: true };
  }

  private async apply(userId: number | null) {
    const { yaml } = this.generate();
    const previous = fs.existsSync(this.configFile)
      ? fs.readFileSync(this.configFile, 'utf8')
      : null;
    fs.mkdirSync(this.opts.configDir, { recursive: true });
    if (previous !== null)
      fs.writeFileSync(path.join(this.opts.configDir, 'config.backup.yml'), previous, {
        mode: 0o600,
      });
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
      fs.writeFileSync(this.configFile, yaml, { mode: 0o600 });
      await fetch(`${this.opts.frigateUrl}/api/restart`, {
        method: 'POST',
        signal: AbortSignal.timeout(5000),
      }).catch(() => undefined);
    }

    await sleep(8000);
    const deadline = Date.now() + this.opts.applyTimeoutS * 1000;
    while (Date.now() < deadline) {
      if (await this.version()) return finish('applied');
      await sleep(2000);
    }

    if (previous !== null) {
      fs.writeFileSync(this.configFile, previous, { mode: 0o600 });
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
