import type { FastifyInstance } from 'fastify';
import { asc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { media, playlistItems, playlists, screens } from '../db/schema.js';
import { audit } from '../auth/audit.js';
import { requireUser } from '../auth/guards.js';
import { badRequest, notFound } from '../lib/errors.js';
import { mediaView } from './media.js';
import { getId, parse, scheduleSchema } from './util.js';

const itemBody = z.object({
  mediaId: z.number().int(),
  durationSeconds: z.number().int().min(1).max(3600).nullish(),
  enabled: z.boolean().default(true),
  // Phase 2 — accepted and stored now so the UI can add them later without API changes.
  validFrom: z.number().int().nullish(),
  validTo: z.number().int().nullish(),
  timeWindows: scheduleSchema.optional(),
});

export function playlistRoutes(app: FastifyInstance, ctx: AppContext) {
  const items = (playlistId: number) =>
    ctx.db
      .select({ item: playlistItems, m: media })
      .from(playlistItems)
      .innerJoin(media, eq(media.id, playlistItems.mediaId))
      .where(eq(playlistItems.playlistId, playlistId))
      .orderBy(asc(playlistItems.position))
      .all()
      .map(({ item, m }) => ({ ...item, media: mediaView(m) }));

  const load = (id: number) => {
    const p = ctx.db.select().from(playlists).where(eq(playlists.id, id)).get();
    if (!p) throw notFound('playlist_not_found');
    return p;
  };

  app.get('/api/playlists', { preHandler: requireUser }, async () => {
    const allScreens = ctx.db
      .select({ id: screens.id, name: screens.name, playlistId: screens.playlistId })
      .from(screens)
      .all();
    const defaultSec = ctx.settings.get().defaultImageSeconds;
    return ctx.db
      .select()
      .from(playlists)
      .orderBy(asc(playlists.name))
      .all()
      .map((p) => {
        const its = items(p.id);
        const totalMs = its.reduce(
          (acc, i) =>
            acc +
            (i.media.kind === 'image'
              ? (i.durationSeconds ?? defaultSec) * 1000
              : (i.media.durationMs ?? 0)),
          0,
        );
        return {
          ...p,
          itemCount: its.length,
          totalMs,
          thumbs: its.slice(0, 4).map((i) => i.media.thumbUrl),
          screens: allScreens
            .filter((s) => s.playlistId === p.id)
            .map((s) => ({ id: s.id, name: s.name })),
        };
      });
  });

  app.get('/api/playlists/:id', { preHandler: requireUser }, async (req) => {
    const p = load(getId(req));
    return { ...p, items: items(p.id) };
  });

  app.post('/api/playlists', { preHandler: requireUser }, async (req) => {
    const b = parse(z.object({ name: z.string().trim().min(1).max(80) }), req.body);
    const p = ctx.db.insert(playlists).values(b).returning().get();
    audit(ctx.db, req, 'create', 'playlist', p.id, b);
    return { ...p, items: [] };
  });

  app.put('/api/playlists/:id', { preHandler: requireUser }, async (req) => {
    const id = getId(req);
    load(id);
    const b = parse(z.object({ name: z.string().trim().min(1).max(80) }), req.body);
    const p = ctx.db
      .update(playlists)
      .set({ ...b, updatedAt: Date.now() })
      .where(eq(playlists.id, id))
      .returning()
      .get();
    audit(ctx.db, req, 'update', 'playlist', id, b);
    return p;
  });

  /** Replaces the full ordered item list (drag & drop reorder sends the whole list). */
  app.put('/api/playlists/:id/items', { preHandler: requireUser }, async (req) => {
    const id = getId(req);
    load(id);
    const list = parse(z.array(itemBody).max(500), req.body);
    const ids = [...new Set(list.map((i) => i.mediaId))];
    const found = ids.length
      ? ctx.db.select({ id: media.id }).from(media).where(inArray(media.id, ids)).all()
      : [];
    if (found.length !== ids.length) throw badRequest('media_not_found');
    ctx.sqlite.transaction(() => {
      ctx.db.delete(playlistItems).where(eq(playlistItems.playlistId, id)).run();
      list.forEach((i, position) =>
        ctx.db
          .insert(playlistItems)
          .values({
            playlistId: id,
            mediaId: i.mediaId,
            position,
            durationSeconds: i.durationSeconds ?? null,
            enabled: i.enabled,
            validFrom: i.validFrom ?? null,
            validTo: i.validTo ?? null,
            timeWindows: i.timeWindows ?? null,
          })
          .run(),
      );
      ctx.db.update(playlists).set({ updatedAt: Date.now() }).where(eq(playlists.id, id)).run();
    })();
    audit(ctx.db, req, 'update_items', 'playlist', id, { count: list.length });
    ctx.bus.emit('playlist:changed', id);
    return { items: items(id) };
  });

  app.delete('/api/playlists/:id', { preHandler: requireUser }, async (req) => {
    const id = getId(req);
    const affected = ctx.db
      .select({ id: screens.id })
      .from(screens)
      .where(eq(screens.playlistId, id))
      .all();
    ctx.db.delete(playlists).where(eq(playlists.id, id)).run();
    for (const s of affected) ctx.players.sendConfig(s.id);
    audit(ctx.db, req, 'delete', 'playlist', id);
    return { ok: true };
  });
}
