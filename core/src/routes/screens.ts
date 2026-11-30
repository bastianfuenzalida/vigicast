import type { FastifyInstance } from 'fastify';
import { asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { playlists, screens } from '../db/schema.js';
import { audit } from '../auth/audit.js';
import { requireAdmin, requireUser } from '../auth/guards.js';
import { badRequest, notFound } from '../lib/errors.js';
import { getId, parse, scheduleSchema } from './util.js';

export function screenRoutes(app: FastifyInstance, ctx: AppContext) {
  const view = (s: typeof screens.$inferSelect) => ({
    id: s.id,
    name: s.name,
    location: s.location,
    playlistId: s.playlistId,
    resolution: s.resolution,
    powerSchedule: s.powerSchedule,
    pairedAt: s.pairedAt,
    lastSeenAt: s.lastSeenAt,
    lastStatus: s.lastStatus,
    version: s.version,
    notes: s.notes,
    runtime: ctx.players.runtimeOf(s.id),
  });
  const checkPlaylist = (id: number | null | undefined) => {
    if (id && !ctx.db.select().from(playlists).where(eq(playlists.id, id)).get())
      throw badRequest('playlist_not_found');
  };

  app.get('/api/screens', { preHandler: requireUser }, async () =>
    ctx.db.select().from(screens).orderBy(asc(screens.name)).all().map(view),
  );

  app.post('/api/screens/pair', { preHandler: requireAdmin }, async (req) => {
    const b = parse(
      z.object({
        code: z
          .string()
          .trim()
          .regex(/^\d{6}$/, 'pairing_code_format'),
        name: z.string().trim().min(1).max(80),
        location: z.string().max(120).nullish(),
        playlistId: z.number().int().nullish(),
      }),
      req.body,
    );
    checkPlaylist(b.playlistId);
    const s = ctx.players.pair(b.code, b);
    audit(ctx.db, req, 'pair', 'screen', s.id, { name: s.name });
    return view(s);
  });

  /** Operators may change only the playlist; admins everything. */
  app.put('/api/screens/:id', { preHandler: requireUser }, async (req) => {
    const id = getId(req);
    const s = ctx.db.select().from(screens).where(eq(screens.id, id)).get();
    if (!s) throw notFound('screen_not_found');
    const isAdmin = req.user!.role === 'admin';
    const b = parse(
      z.object({
        name: z.string().trim().min(1).max(80).optional(),
        location: z.string().max(120).nullish(),
        playlistId: z.number().int().nullish(),
        resolution: z.string().max(20).nullish(),
        powerSchedule: scheduleSchema.optional(),
        notes: z.string().max(1000).nullish(),
      }),
      req.body,
    );
    if (!isAdmin && Object.keys(b).some((k) => k !== 'playlistId'))
      throw badRequest('operator_playlist_only');
    checkPlaylist(b.playlistId);
    const updated = ctx.db
      .update(screens)
      .set({
        ...(b.name !== undefined ? { name: b.name } : {}),
        ...(b.location !== undefined ? { location: b.location ?? null } : {}),
        ...(b.playlistId !== undefined ? { playlistId: b.playlistId ?? null } : {}),
        ...(b.resolution !== undefined ? { resolution: b.resolution ?? null } : {}),
        ...(b.powerSchedule !== undefined ? { powerSchedule: b.powerSchedule } : {}),
        ...(b.notes !== undefined ? { notes: b.notes ?? null } : {}),
      })
      .where(eq(screens.id, id))
      .returning()
      .get();
    audit(ctx.db, req, 'update', 'screen', id, b);
    ctx.players.sendConfig(id);
    return view(updated);
  });

  app.delete('/api/screens/:id', { preHandler: requireAdmin }, async (req) => {
    const id = getId(req);
    ctx.players.unpair(id);
    ctx.db.delete(screens).where(eq(screens.id, id)).run();
    audit(ctx.db, req, 'delete', 'screen', id);
    ctx.bus.emit('rules:changed');
    return { ok: true };
  });

  app.post('/api/screens/:id/command', { preHandler: requireUser }, async (req) => {
    const id = getId(req);
    const cmd = parse(
      z.discriminatedUnion('type', [
        z.object({ type: z.literal('reload') }),
        z.object({ type: z.literal('identify') }),
        z.object({ type: z.literal('hide_camera') }),
        z.object({
          type: z.literal('show_camera'),
          cameraId: z.number().int(),
          mode: z.enum(['full', 'pip']).default('full'),
          viewMode: z.enum(['live', 'annotated']).default('live'),
          fitMode: z.enum(['contain', 'cover', 'fill', 'adapt']).default('cover'),
          durationSeconds: z.number().int().min(1).max(3600).default(20),
        }),
      ]),
      req.body,
    );
    if (cmd.type === 'show_camera') ctx.cameras.get(cmd.cameraId);
    const delivered = ctx.players.command(id, cmd);
    audit(ctx.db, req, `command:${cmd.type}`, 'screen', id);
    return { delivered };
  });
}
