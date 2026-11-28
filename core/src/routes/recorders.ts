import type { FastifyInstance } from 'fastify';
import { asc, count, eq, max } from 'drizzle-orm';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { cameras, recorders } from '../db/schema.js';
import { audit } from '../auth/audit.js';
import { requireAdmin } from '../auth/guards.js';
import { recorderConn, type RecorderRow } from '../cameras/service.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { getDriver, RTSP_TEMPLATES, type RecorderConn } from '../recorders/index.js';
import { getId, parse, port } from './util.js';

const recorderBody = z.object({
  name: z.string().trim().min(1).max(80),
  brand: z.enum(['dahua', 'hikvision', 'generic']),
  host: z.string().trim().min(1).max(253),
  rtspPort: port.default(554),
  httpPort: port.default(80),
  useHttps: z.boolean().default(false),
  username: z.string().max(100).default(''),
  /** Omitted or empty on update = keep the stored password. */
  password: z.string().max(200).optional(),
  rtspTemplate: z.string().max(500).nullish(),
  notes: z.string().max(1000).nullish(),
});

export function publicRecorder(r: RecorderRow, cameraCount = 0) {
  return {
    id: r.id,
    name: r.name,
    brand: r.brand,
    host: r.host,
    rtspPort: r.rtspPort,
    httpPort: r.httpPort,
    useHttps: r.useHttps,
    username: r.username,
    hasPassword: !!r.passwordEnc,
    password: r.passwordEnc ? '********' : '',
    rtspTemplate: r.rtspTemplate,
    effectiveTemplate: r.rtspTemplate || RTSP_TEMPLATES[r.brand],
    model: r.model,
    channelCount: r.channelCount,
    notes: r.notes,
    cameraCount,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

export function recorderRoutes(app: FastifyInstance, ctx: AppContext) {
  const load = (id: number) => {
    const r = ctx.db.select().from(recorders).where(eq(recorders.id, id)).get();
    if (!r) throw notFound('recorder_not_found');
    return r;
  };
  const camCount = (id: number) =>
    ctx.db.select({ n: count() }).from(cameras).where(eq(cameras.recorderId, id)).get()?.n ?? 0;

  app.get('/api/recorders', { preHandler: requireAdmin }, async () =>
    ctx.db
      .select()
      .from(recorders)
      .orderBy(asc(recorders.name))
      .all()
      .map((r) => publicRecorder(r, camCount(r.id))),
  );

  app.get('/api/recorders/:id', { preHandler: requireAdmin }, async (req) => {
    const r = load(getId(req));
    return publicRecorder(r, camCount(r.id));
  });

  app.post('/api/recorders', { preHandler: requireAdmin }, async (req) => {
    const b = parse(recorderBody, req.body);
    // A generic recorder without template can still be used by direct-RTSP cameras.
    const r = ctx.db
      .insert(recorders)
      .values({
        name: b.name,
        brand: b.brand,
        host: b.host,
        rtspPort: b.rtspPort,
        httpPort: b.httpPort,
        useHttps: b.useHttps,
        username: b.username,
        passwordEnc: ctx.secrets.encryptOpt(b.password),
        rtspTemplate: b.rtspTemplate || null,
        notes: b.notes ?? null,
      })
      .returning()
      .get();
    audit(ctx.db, req, 'create', 'recorder', r.id, { ...b });
    return publicRecorder(r);
  });

  app.put('/api/recorders/:id', { preHandler: requireAdmin }, async (req) => {
    const id = getId(req);
    load(id);
    const b = parse(recorderBody, req.body);
    const patch: Partial<typeof recorders.$inferInsert> = {
      name: b.name,
      brand: b.brand,
      host: b.host,
      rtspPort: b.rtspPort,
      httpPort: b.httpPort,
      useHttps: b.useHttps,
      username: b.username,
      rtspTemplate: b.rtspTemplate || null,
      notes: b.notes ?? null,
      updatedAt: Date.now(),
    };
    if (b.password && b.password !== '********')
      patch.passwordEnc = ctx.secrets.encrypt(b.password);
    const r = ctx.db.update(recorders).set(patch).where(eq(recorders.id, id)).returning().get();
    audit(ctx.db, req, 'update', 'recorder', id, { ...b });
    ctx.bus.emit('cameras:changed');
    return publicRecorder(r, camCount(id));
  });

  app.delete('/api/recorders/:id', { preHandler: requireAdmin }, async (req) => {
    const id = getId(req);
    load(id);
    if (camCount(id) > 0) throw conflict('recorder_has_cameras');
    ctx.db.delete(recorders).where(eq(recorders.id, id)).run();
    audit(ctx.db, req, 'delete', 'recorder', id);
    return { ok: true };
  });

  /** Test with unsaved form data (password may be omitted when editing → stored one is used). */
  app.post('/api/recorders/test', { preHandler: requireAdmin }, async (req) => {
    const b = parse(recorderBody.extend({ id: z.number().int().optional() }), req.body);
    let password = b.password ?? '';
    if ((!password || password === '********') && b.id)
      password = ctx.secrets.decryptOpt(load(b.id).passwordEnc);
    const conn: RecorderConn = { ...b, password, rtspTemplate: b.rtspTemplate ?? null };
    const result = await getDriver(b.brand).testConnection(conn);
    if (result.ok && b.id) {
      ctx.db
        .update(recorders)
        .set({ model: result.model ?? null, channelCount: result.channelCount ?? null })
        .where(eq(recorders.id, b.id))
        .run();
    }
    return result;
  });

  app.post('/api/recorders/:id/test', { preHandler: requireAdmin }, async (req) => {
    const r = load(getId(req));
    const result = await getDriver(r.brand).testConnection(recorderConn(r, ctx.secrets));
    if (result.ok) {
      ctx.db
        .update(recorders)
        .set({
          model: result.model ?? r.model,
          channelCount: result.channelCount ?? r.channelCount,
        })
        .where(eq(recorders.id, r.id))
        .run();
    }
    return result;
  });

  app.get('/api/recorders/:id/channels', { preHandler: requireAdmin }, async (req) => {
    const r = load(getId(req));
    const driver = getDriver(r.brand);
    if (!driver.supportsDiscovery) return { supported: false, channels: [] };
    try {
      const channels = await driver.discoverChannels(recorderConn(r, ctx.secrets));
      const existing = ctx.db
        .select({ channel: cameras.channel, id: cameras.id })
        .from(cameras)
        .where(eq(cameras.recorderId, r.id))
        .all();
      return {
        supported: true,
        channels: channels.map((c) => ({
          ...c,
          cameraId: existing.find((e) => e.channel === c.channel)?.id ?? null,
        })),
      };
    } catch (e) {
      throw badRequest('discovery_failed', (e as Error).message);
    }
  });

  /** Creates cameras for the selected channels. */
  app.post('/api/recorders/:id/import', { preHandler: requireAdmin }, async (req) => {
    const r = load(getId(req));
    const b = parse(
      z.object({
        channels: z
          .array(
            z.object({
              channel: z.number().int().min(1).max(512),
              name: z.string().trim().min(1).max(80),
            }),
          )
          .min(1)
          .max(256),
        detectStream: z.enum(['main', 'sub']).default('sub'),
        viewStream: z.enum(['main', 'sub']).default('sub'),
      }),
      req.body,
    );
    let order =
      (ctx.db
        .select({ m: max(cameras.sortOrder) })
        .from(cameras)
        .get()?.m ?? 0) + 1;
    const created = [];
    for (const ch of b.channels) {
      const exists = ctx.db
        .select()
        .from(cameras)
        .where(eq(cameras.recorderId, r.id))
        .all()
        .find((c) => c.channel === ch.channel);
      if (exists) continue;
      created.push(
        ctx.db
          .insert(cameras)
          .values({
            name: ch.name,
            sourceType: 'recorder',
            recorderId: r.id,
            channel: ch.channel,
            detectStream: b.detectStream,
            viewStream: b.viewStream,
            sortOrder: order++,
          })
          .returning()
          .get(),
      );
    }
    audit(ctx.db, req, 'import_channels', 'recorder', r.id, { count: created.length });
    ctx.bus.emit('cameras:changed');
    return {
      created: created.length,
      cameras: created.map((c) => ({ id: c.id, name: c.name, channel: c.channel })),
    };
  });
}
