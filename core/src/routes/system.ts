import type { FastifyInstance } from 'fastify';
import { and, count, desc, eq, gte, lt } from 'drizzle-orm';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { auditLog, cameras, detectionEvents } from '../db/schema.js';
import { audit } from '../auth/audit.js';
import { currentUser, requireAdmin, requireUser } from '../auth/guards.js';
import { badRequest } from '../lib/errors.js';
import { isValidTimeZone } from '../lib/schedule.js';
import { detectorTypes } from '../settings/service.js';
import { checkLicense } from '../system/license.js';
import { parse } from './util.js';
import { go2rtcWsEndpoint } from '../live/proxy.js';

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);

async function reachable(url: string): Promise<{ ok: boolean; status?: number; error?: string }> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
    await res.arrayBuffer().catch(() => undefined);
    return { ok: res.ok, status: res.status };
  } catch (e) {
    const err = e as Error & { cause?: { code?: string } };
    return { ok: false, error: err.cause?.code ?? err.name };
  }
}

/**
 * Live video (MSE) needs core → go2rtc. Frigate 0.17 talks to go2rtc on 127.0.0.1:1984; if
 * go2rtc only listens on loopback, "direct" fails while "viaFrigate" works → set GO2RTC_WS_URL.
 */
async function go2rtcStatus(env: {
  GO2RTC_URL: string;
  GO2RTC_WS_URL?: string;
  FRIGATE_URL: string;
}) {
  const [direct, viaFrigate] = await Promise.all([
    reachable(`${env.GO2RTC_URL}/api/streams`),
    reachable(`${env.FRIGATE_URL}/api/go2rtc/streams`),
  ]);
  return {
    url: env.GO2RTC_URL,
    wsEndpoint: go2rtcWsEndpoint(env),
    wsOverride: !!env.GO2RTC_WS_URL,
    direct,
    viaFrigate,
  };
}

export function systemRoutes(app: FastifyInstance, ctx: AppContext) {
  const brandingDir = path.join(ctx.env.dataDir, 'branding');

  // ------------------------------------------------------------------ settings

  app.get('/api/settings', { preHandler: requireUser }, async () => {
    const s = ctx.settings.get();
    return { ...s, license: { key: s.license.key ? '********' : null } };
  });

  app.put('/api/settings', { preHandler: requireAdmin }, async (req) => {
    const b = parse(
      z
        .object({
          siteName: z.string().trim().min(1).max(100),
          timezone: z.string().refine(isValidTimeZone, 'invalid_timezone'),
          language: z.enum(['es', 'en']),
          branding: z
            .object({
              productName: z.string().trim().min(1).max(60),
              primaryColor: hex,
              accentColor: hex,
            })
            .partial(),
          detector: z
            .object({
              type: z.enum(detectorTypes),
              hwaccel: z.enum(['none', 'vaapi', 'qsv', 'rpi']),
              cpuThreads: z.number().int().min(1).max(16),
            })
            .partial(),
          retentionDays: z.number().int().min(1).max(365),
          snapshotRetentionDays: z.number().min(0.25).max(365),
          maxContentGb: z.number().min(0).max(10_000),
          maxUploadMb: z.number().int().min(1).max(10_000),
          defaultImageSeconds: z.number().int().min(1).max(3600),
          licenseKey: z.string().max(4000).nullable(),
        })
        .partial(),
      req.body,
    );
    const { licenseKey, ...rest } = b;
    const s = ctx.settings.update({
      ...rest,
      ...(licenseKey !== undefined ? { license: { key: licenseKey || null } } : {}),
    });
    audit(ctx.db, req, 'update', 'settings', null, b);
    ctx.players.pushAllConfigs();
    return { ...s, license: { key: s.license.key ? '********' : null } };
  });

  app.post('/api/settings/logo', { preHandler: requireAdmin }, async (req) => {
    const file = await req.file({ limits: { fileSize: 2 * 1024 * 1024, files: 1 } });
    if (!file) throw badRequest('no_file');
    const ext = {
      'image/png': 'png',
      'image/jpeg': 'jpg',
      'image/svg+xml': 'svg',
      'image/webp': 'webp',
    }[file.mimetype];
    if (!ext) {
      file.file.resume();
      throw badRequest('unsupported_file_type');
    }
    fs.mkdirSync(brandingDir, { recursive: true });
    const name = `logo-${Date.now()}.${ext}`;
    await pipeline(file.file, fs.createWriteStream(path.join(brandingDir, name)));
    if (file.file.truncated) {
      fs.rmSync(path.join(brandingDir, name), { force: true });
      throw badRequest('file_too_large');
    }
    const old = ctx.settings.get().branding.logoFile;
    ctx.settings.update({ branding: { logoFile: name } });
    if (old) fs.rmSync(path.join(brandingDir, old), { force: true });
    audit(ctx.db, req, 'update_logo', 'settings');
    ctx.players.pushAllConfigs();
    return { logoUrl: `/branding/${name}` };
  });

  app.delete('/api/settings/logo', { preHandler: requireAdmin }, async (req) => {
    const old = ctx.settings.get().branding.logoFile;
    ctx.settings.update({ branding: { logoFile: null } });
    if (old) fs.rmSync(path.join(brandingDir, old), { force: true });
    audit(ctx.db, req, 'delete_logo', 'settings');
    ctx.players.pushAllConfigs();
    return { ok: true };
  });

  // ------------------------------------------------------------------ storage

  app.post('/api/system/storage/refresh', { preHandler: requireAdmin }, async () =>
    ctx.storage.refresh(),
  );

  /** Deletes Frigate events + snapshots older than N days (default: snapshot retention). */
  app.post('/api/system/snapshots/cleanup', { preHandler: requireAdmin }, async (req) => {
    const b = parse(
      z.object({ olderThanDays: z.number().min(0).max(365).optional() }),
      req.body ?? {},
    );
    const days = b.olderThanDays ?? ctx.settings.get().snapshotRetentionDays;
    let result;
    try {
      result = await ctx.frigate.cleanupSnapshots(days);
    } catch (e) {
      throw badRequest('frigate_unreachable', (e as Error).message);
    }
    audit(ctx.db, req, 'snapshots_cleanup', 'frigate', null, { olderThanDays: days, ...result });
    const storage = await ctx.storage.refresh();
    return { ...result, olderThanDays: days, storage };
  });

  // ------------------------------------------------------------------ status

  app.get('/api/system/status', { preHandler: requireUser }, async () => {
    const [frigateVersion, stats, go2rtc] = await Promise.all([
      ctx.frigate.version(),
      ctx.frigate.stats(),
      go2rtcStatus(ctx.env),
    ]);
    const storage = ctx.storage.get() ?? (await ctx.storage.refresh());
    const s = ctx.settings.get();
    const camStats = (stats?.cameras ?? {}) as Record<
      string,
      { camera_fps?: number; detection_fps?: number; process_fps?: number }
    >;
    const camList = ctx.db
      .select({ id: cameras.id, name: cameras.name, enabled: cameras.enabled })
      .from(cameras)
      .all();
    return {
      version: ctx.version,
      uptimeS: Math.round((Date.now() - ctx.startedAt) / 1000),
      installationId: s.installationId,
      go2rtc,
      // detection pipeline health: alert=true → "Detección inactiva: el bus MQTT no responde"
      mqtt: {
        ...ctx.mqttHealth.state(),
        error: ctx.triggers.status().find((t) => t.type === 'frigate')?.error ?? null,
      },
      frigate: {
        reachable: !!frigateVersion,
        version: frigateVersion,
        dirty: ctx.frigate.isDirty(),
        blockingErrors: ctx.frigate.generate().errors.length,
        configModified: ctx.frigate.configDrift().modified,
        apply: ctx.frigate.applyState(),
        detectors: stats?.detectors ?? null,
      },
      triggers: ctx.triggers.status(),
      cameras: camList.map((c) => ({
        ...c,
        fps: camStats[`cam${c.id}`]?.camera_fps ?? null,
        detectionFps: camStats[`cam${c.id}`]?.detection_fps ?? null,
      })),
      screens: {
        online: ctx.players.onlineCount(),
        pendingPairing: ctx.players.pendingCodes().length,
      },
      disk: storage.disk,
      storage,
      license: checkLicense(s.license.key, s.installationId, ctx.env.LICENSE_PUBLIC_KEY),
    };
  });

  // ------------------------------------------------------------------ frigate

  app.get('/api/frigate/config', { preHandler: requireAdmin }, async () => {
    const g = ctx.frigate.generate(true);
    return {
      yaml: g.yaml,
      warnings: g.warnings,
      errors: g.errors,
      notices: g.notices,
      dirty: ctx.frigate.isDirty(),
      drift: ctx.frigate.configDrift(),
      configVersion: ctx.env.FRIGATE_CONFIG_VERSION,
      apply: ctx.frigate.applyState(),
    };
  });

  app.post('/api/frigate/apply', { preHandler: requireAdmin }, async (req) => {
    const { warnings, errors } = ctx.frigate.generate(true);
    if (errors.length) {
      throw badRequest(errors[0].error, 'The configuration has blocking errors', errors);
    }
    const r = ctx.frigate.startApply(currentUser(req).id);
    audit(ctx.db, req, 'apply', 'frigate');
    return { ...r, warnings, apply: ctx.frigate.applyState() };
  });

  // ------------------------------------------------------------------ logs

  app.get('/api/system/events', { preHandler: requireUser }, async (req) => {
    const q = parse(
      z.object({
        limit: z.coerce.number().int().min(1).max(500).default(100),
        before: z.coerce.number().int().optional(),
        cameraId: z.coerce.number().int().optional(),
      }),
      req.query,
    );
    const conds = [gte(detectionEvents.ts, 0)];
    if (q.before) conds.push(lt(detectionEvents.ts, q.before));
    if (q.cameraId) conds.push(eq(detectionEvents.cameraId, q.cameraId));
    return ctx.db
      .select()
      .from(detectionEvents)
      .where(and(...conds))
      .orderBy(desc(detectionEvents.ts))
      .limit(q.limit)
      .all();
  });

  app.get('/api/system/audit', { preHandler: requireAdmin }, async (req) => {
    const q = parse(
      z.object({
        limit: z.coerce.number().int().min(1).max(500).default(100),
        before: z.coerce.number().int().optional(),
      }),
      req.query,
    );
    const where = q.before ? lt(auditLog.ts, q.before) : undefined;
    const rows = ctx.db
      .select()
      .from(auditLog)
      .where(where)
      .orderBy(desc(auditLog.ts))
      .limit(q.limit)
      .all();
    const total = ctx.db.select({ n: count() }).from(auditLog).get()?.n ?? 0;
    return { rows, total };
  });
}
