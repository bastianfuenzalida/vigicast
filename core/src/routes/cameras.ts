import type { FastifyInstance } from 'fastify';
import { eq, max } from 'drizzle-orm';
import { z } from 'zod';
import { TRACKABLE_LABELS } from '../db/schema.js';
import type { AppContext } from '../context.js';
import { cameras, motionMasks, recorders, zones } from '../db/schema.js';
import { audit } from '../auth/audit.js';
import { requireAdmin, requireUser } from '../auth/guards.js';
import type { CameraRow } from '../cameras/service.js';
import { badRequest, notFound } from '../lib/errors.js';
import { getId, parse, polygon } from './util.js';

const rtspUrl = z
  .string()
  .trim()
  .max(1000)
  .refine((u) => /^(rtsps?|http|https):\/\//i.test(u), 'invalid_url');

const cameraBody = z
  .object({
    name: z.string().trim().min(1).max(80),
    sourceType: z.enum(['recorder', 'rtsp']),
    recorderId: z.number().int().nullish(),
    channel: z.number().int().min(1).max(512).nullish(),
    /** Direct URLs. On update, omitted/masked values keep the stored URL. */
    rtspMain: z.string().max(1000).optional(),
    rtspSub: z.string().max(1000).optional(),
    detectStream: z.enum(['main', 'sub']).default('sub'),
    viewStream: z.enum(['main', 'sub']).default('sub'),
    viewTranscode: z.boolean().default(false),
    detectWidth: z.number().int().min(160).max(3840).nullish(),
    detectHeight: z.number().int().min(120).max(2160).nullish(),
    detectFps: z.number().int().min(1).max(30).default(5),
    trackObjects: z
      .array(z.enum(TRACKABLE_LABELS))
      .min(1)
      .max(TRACKABLE_LABELS.length)
      .default(['person']),
    annotatedFps: z.number().int().min(2).max(10).default(5),
    objectScores: z.record(z.enum(TRACKABLE_LABELS), z.number().min(0.3).max(0.95)).default({}),
    enabled: z.boolean().default(true),
    sortOrder: z.number().int().optional(),
  })
  .superRefine((b, c) => {
    if (b.sourceType === 'recorder' && (!b.recorderId || !b.channel))
      c.addIssue({
        code: 'custom',
        message: 'recorder_and_channel_required',
        path: ['recorderId'],
      });
  });

const zoneBody = z.object({
  name: z.string().trim().min(1).max(60),
  points: polygon,
  objects: z.array(z.enum(TRACKABLE_LABELS)).min(1).default(['person']),
  minScore: z.number().min(0.1).max(0.99).default(0.6),
  inertia: z.number().int().min(1).max(30).default(3),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .default('#22c55e'),
  enabled: z.boolean().default(true),
});

const maskBody = z.object({
  name: z.string().max(60).default(''),
  points: polygon,
  zoneId: z.number().int().nullish(),
});

export function cameraRoutes(app: FastifyInstance, ctx: AppContext) {
  const view = (c: CameraRow) => {
    const masked = ctx.cameras.maskedUrls(c);
    return {
      ...c,
      rtspMainEnc: undefined,
      rtspSubEnc: undefined,
      urls: masked,
      zoneCount: ctx.cameras.zonesOf(c.id).length,
      /** An enabled rule shows this camera "with detection" → annotatedFps may raise detect.fps. */
      annotatedInUse: ctx.cameras.annotatedInUseIds().has(c.id),
    };
  };

  app.get('/api/cameras', { preHandler: requireUser }, async () => ctx.cameras.list().map(view));

  app.get('/api/cameras/:id', { preHandler: requireUser }, async (req) => {
    const c = ctx.cameras.get(getId(req));
    return { ...view(c), zones: ctx.cameras.zonesOf(c.id), masks: ctx.cameras.masksOf(c.id) };
  });

  const toRow = (b: z.infer<typeof cameraBody>, existing?: CameraRow) => {
    if (b.sourceType === 'recorder' && b.recorderId) {
      if (!ctx.db.select().from(recorders).where(eq(recorders.id, b.recorderId)).get())
        throw badRequest('recorder_not_found');
    }
    const keepOrEncrypt = (val: string | undefined, enc: string | null | undefined) => {
      if (val === undefined || val.includes('****')) return enc ?? null;
      if (val.trim() === '') return null;
      if (!rtspUrl.safeParse(val).success) throw badRequest('invalid_url');
      return ctx.secrets.encrypt(val.trim());
    };
    const row = {
      name: b.name,
      sourceType: b.sourceType,
      recorderId: b.sourceType === 'recorder' ? (b.recorderId ?? null) : null,
      channel: b.sourceType === 'recorder' ? (b.channel ?? null) : null,
      rtspMainEnc:
        b.sourceType === 'rtsp' ? keepOrEncrypt(b.rtspMain, existing?.rtspMainEnc) : null,
      rtspSubEnc: b.sourceType === 'rtsp' ? keepOrEncrypt(b.rtspSub, existing?.rtspSubEnc) : null,
      detectStream: b.detectStream,
      viewStream: b.viewStream,
      viewTranscode: b.viewTranscode,
      detectWidth: b.detectWidth ?? null,
      detectHeight: b.detectHeight ?? null,
      detectFps: b.detectFps,
      trackObjects: [...new Set(b.trackObjects)],
      annotatedFps: b.annotatedFps,
      // keep only scores of tracked labels, rounded to 2 decimals
      objectScores: Object.fromEntries(
        Object.entries(b.objectScores)
          .filter(([l]) => b.trackObjects.includes(l as (typeof b.trackObjects)[number]))
          .map(([l, v]) => [l, Math.round((v as number) * 100) / 100]),
      ),
      enabled: b.enabled,
      updatedAt: Date.now(),
    };
    if (row.sourceType === 'rtsp' && !row.rtspMainEnc) throw badRequest('camera_missing_url');
    return row;
  };

  app.post('/api/cameras', { preHandler: requireAdmin }, async (req) => {
    const b = parse(cameraBody, req.body);
    const order =
      b.sortOrder ??
      (ctx.db
        .select({ m: max(cameras.sortOrder) })
        .from(cameras)
        .get()?.m ?? 0) + 1;
    const c = ctx.db
      .insert(cameras)
      .values({ ...toRow(b), sortOrder: order })
      .returning()
      .get();
    audit(ctx.db, req, 'create', 'camera', c.id, { name: c.name });
    ctx.bus.emit('cameras:changed');
    return view(c);
  });

  app.put('/api/cameras/:id', { preHandler: requireAdmin }, async (req) => {
    const existing = ctx.cameras.get(getId(req));
    const b = parse(cameraBody, req.body);
    const c = ctx.db
      .update(cameras)
      .set({
        ...toRow(b, existing),
        ...(b.sortOrder !== undefined ? { sortOrder: b.sortOrder } : {}),
      })
      .where(eq(cameras.id, existing.id))
      .returning()
      .get();
    audit(ctx.db, req, 'update', 'camera', c.id, { name: c.name });
    ctx.bus.emit('cameras:changed');
    return view(c);
  });

  app.delete('/api/cameras/:id', { preHandler: requireAdmin }, async (req) => {
    const c = ctx.cameras.get(getId(req));
    ctx.db.delete(cameras).where(eq(cameras.id, c.id)).run();
    audit(ctx.db, req, 'delete', 'camera', c.id, { name: c.name });
    ctx.bus.emit('cameras:changed');
    ctx.bus.emit('rules:changed');
    return { ok: true };
  });

  app.get('/api/cameras/:id/snapshot', { preHandler: requireUser }, async (req, reply) => {
    const id = getId(req);
    try {
      const jpeg = await ctx.cameras.snapshot(id);
      return reply
        .header('content-type', 'image/jpeg')
        .header('cache-control', 'no-store')
        .send(jpeg);
    } catch (e) {
      throw badRequest('snapshot_failed', (e as Error).message);
    }
  });

  app.post('/api/cameras/:id/probe', { preHandler: requireAdmin }, async (req) => {
    const cam = ctx.cameras.get(getId(req));
    const b = parse(z.object({ stream: z.enum(['main', 'sub']).default('main') }), req.body ?? {});
    const result = await ctx.cameras.probe(cam, b.stream);
    const video = result.streams.find((s) => s.type === 'video');
    // Frigate 0.17 needs explicit detect width/height: store the detection stream's resolution.
    let savedDetectSize = false;
    if (result.ok && b.stream === cam.detectStream && video?.width && video?.height) {
      ctx.cameras.saveDetectSize(cam.id, video.width, video.height);
      savedDetectSize = true;
    }
    // the view stream resolution feeds fit "adapt" (live mode) on the TV
    let savedViewSize = false;
    if (result.ok && b.stream === cam.viewStream && video?.width && video?.height) {
      ctx.cameras.saveViewSize(cam.id, video.width, video.height);
      savedViewSize = true;
    }
    if (savedDetectSize || savedViewSize) ctx.bus.emit('cameras:changed');
    return {
      ...result,
      video,
      savedDetectSize,
      savedViewSize,
      warnings: video && /hevc|h265/i.test(video.codec) ? ['hevc_needs_transcode'] : [],
    };
  });

  /** Probes the detection stream of every enabled camera that has no detect size yet. */
  app.post('/api/cameras/probe-missing', { preHandler: requireAdmin }, async (req) => {
    const pending = ctx.cameras
      .list()
      .filter((c) => c.enabled && (!c.detectWidth || !c.detectHeight));
    const results: {
      cameraId: number;
      ok: boolean;
      width?: number;
      height?: number;
      error?: string;
    }[] = [];
    for (const cam of pending) {
      try {
        const r = await ctx.cameras.probe(cam, cam.detectStream);
        const v = r.streams.find((s) => s.type === 'video');
        if (r.ok && v?.width && v?.height) {
          ctx.cameras.saveDetectSize(cam.id, v.width, v.height);
          if (cam.viewStream === cam.detectStream)
            ctx.cameras.saveViewSize(cam.id, v.width, v.height);
          results.push({ cameraId: cam.id, ok: true, width: v.width, height: v.height });
        } else results.push({ cameraId: cam.id, ok: false, error: r.error ?? 'no_video' });
      } catch (e) {
        results.push({ cameraId: cam.id, ok: false, error: (e as Error).message });
      }
    }
    if (results.some((r) => r.ok)) ctx.bus.emit('cameras:changed');
    audit(ctx.db, req, 'probe_missing', 'camera', null, { count: results.length });
    return { results };
  });

  // ------------------------------------------------------------------ zones

  app.get('/api/cameras/:id/zones', { preHandler: requireUser }, async (req) =>
    ctx.cameras.zonesOf(getId(req)),
  );

  app.post('/api/cameras/:id/zones', { preHandler: requireAdmin }, async (req) => {
    const cam = ctx.cameras.get(getId(req));
    const b = parse(zoneBody, req.body);
    const z = ctx.db
      .insert(zones)
      .values({ ...b, cameraId: cam.id })
      .returning()
      .get();
    audit(ctx.db, req, 'create', 'zone', z.id, { cameraId: cam.id, name: z.name });
    ctx.bus.emit('zones:changed');
    return z;
  });

  app.put('/api/zones/:id', { preHandler: requireAdmin }, async (req) => {
    const id = getId(req);
    if (!ctx.db.select().from(zones).where(eq(zones.id, id)).get())
      throw notFound('zone_not_found');
    const b = parse(zoneBody, req.body);
    const z = ctx.db.update(zones).set(b).where(eq(zones.id, id)).returning().get();
    audit(ctx.db, req, 'update', 'zone', id, { name: z.name });
    ctx.bus.emit('zones:changed');
    return z;
  });

  app.delete('/api/zones/:id', { preHandler: requireAdmin }, async (req) => {
    const id = getId(req);
    ctx.db.delete(zones).where(eq(zones.id, id)).run();
    audit(ctx.db, req, 'delete', 'zone', id);
    ctx.bus.emit('zones:changed');
    ctx.bus.emit('rules:changed');
    return { ok: true };
  });

  // ------------------------------------------------------------------ motion masks

  app.post('/api/cameras/:id/masks', { preHandler: requireAdmin }, async (req) => {
    const cam = ctx.cameras.get(getId(req));
    const b = parse(maskBody, req.body);
    const m = ctx.db
      .insert(motionMasks)
      .values({ ...b, zoneId: b.zoneId ?? null, cameraId: cam.id })
      .returning()
      .get();
    audit(ctx.db, req, 'create', 'motion_mask', m.id, { cameraId: cam.id });
    ctx.bus.emit('zones:changed');
    return m;
  });

  app.put('/api/masks/:id', { preHandler: requireAdmin }, async (req) => {
    const id = getId(req);
    const b = parse(maskBody, req.body);
    const m = ctx.db
      .update(motionMasks)
      .set({ ...b, zoneId: b.zoneId ?? null })
      .where(eq(motionMasks.id, id))
      .returning()
      .get();
    if (!m) throw notFound('mask_not_found');
    audit(ctx.db, req, 'update', 'motion_mask', id);
    ctx.bus.emit('zones:changed');
    return m;
  });

  app.delete('/api/masks/:id', { preHandler: requireAdmin }, async (req) => {
    const id = getId(req);
    ctx.db.delete(motionMasks).where(eq(motionMasks.id, id)).run();
    audit(ctx.db, req, 'delete', 'motion_mask', id);
    ctx.bus.emit('zones:changed');
    return { ok: true };
  });
}
