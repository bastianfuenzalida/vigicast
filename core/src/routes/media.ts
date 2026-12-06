import type { FastifyInstance } from 'fastify';
import { count, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { media, playlistItems } from '../db/schema.js';
import { audit } from '../auth/audit.js';
import { currentUser, requireUser } from '../auth/guards.js';
import { badRequest, HttpError, notFound } from '../lib/errors.js';
import { diskUsage } from '../system/storage.js';
import type { MediaRow } from '../media/service.js';
import { getId, parse } from './util.js';

export const mediaView = (m: MediaRow) => ({
  ...m,
  url: m.fileName ? `/media/files/${m.fileName}` : null,
  thumbUrl: m.thumbName ? `/media/thumbs/${m.thumbName}` : null,
});

export function mediaRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get('/api/media', { preHandler: requireUser }, async () => {
    const usage = new Map(
      ctx.db
        .select({ mediaId: playlistItems.mediaId, n: count() })
        .from(playlistItems)
        .groupBy(playlistItems.mediaId)
        .all()
        .map((r) => [r.mediaId, r.n]),
    );
    return ctx.db
      .select()
      .from(media)
      .orderBy(desc(media.createdAt))
      .all()
      .map((m) => ({ ...mediaView(m), usedIn: usage.get(m.id) ?? 0 }));
  });

  app.get('/api/media/:id', { preHandler: requireUser }, async (req) => {
    const m = ctx.db
      .select()
      .from(media)
      .where(eq(media.id, getId(req)))
      .get();
    if (!m) throw notFound('media_not_found');
    return mediaView(m);
  });

  /** multipart/form-data, field "file". Size limit from settings.maxUploadMb. */
  app.post('/api/media', { preHandler: requireUser }, async (req) => {
    const s = ctx.settings.get();
    const quota = s.maxContentGb > 0 ? s.maxContentGb * 1024 ** 3 : null;
    // refuse early: content quota already used, or the disk is almost full
    if (quota !== null && ctx.storage.contentBytes() >= quota) {
      throw new HttpError(413, 'content_quota_exceeded');
    }
    const disk = await diskUsage(ctx.env.dataDir);
    if (disk && disk.freeBytes < ctx.env.MIN_FREE_UPLOAD_MB * 1024 * 1024) {
      throw new HttpError(507, 'disk_full');
    }
    const limit = s.maxUploadMb * 1024 * 1024;
    const file = await req.file({ limits: { fileSize: limit, files: 1 } });
    if (!file) throw badRequest('no_file');
    const row = await ctx.media.ingest(
      file.file,
      file.filename,
      file.mimetype,
      currentUser(req).id,
    );
    // the upload size is only known now: undo it if it pushed the total over the quota
    if (quota !== null && ctx.storage.contentBytes() > quota) {
      ctx.media.remove(row);
      throw new HttpError(413, 'content_quota_exceeded');
    }
    audit(ctx.db, req, 'upload', 'media', row.id, { name: row.originalName, size: row.sizeBytes });
    return mediaView(row);
  });

  app.put('/api/media/:id', { preHandler: requireUser }, async (req) => {
    const id = getId(req);
    const b = parse(z.object({ originalName: z.string().trim().min(1).max(255) }), req.body);
    const m = ctx.db.update(media).set(b).where(eq(media.id, id)).returning().get();
    if (!m) throw notFound('media_not_found');
    return mediaView(m);
  });

  app.delete('/api/media/:id', { preHandler: requireUser }, async (req) => {
    const id = getId(req);
    const m = ctx.db.select().from(media).where(eq(media.id, id)).get();
    if (!m) throw notFound('media_not_found');
    const playlistIds = [
      ...new Set(
        ctx.db
          .select({ p: playlistItems.playlistId })
          .from(playlistItems)
          .where(eq(playlistItems.mediaId, id))
          .all()
          .map((r) => r.p),
      ),
    ];
    ctx.media.remove(m);
    for (const p of playlistIds) ctx.bus.emit('playlist:changed', p);
    audit(ctx.db, req, 'delete', 'media', id, { name: m.originalName });
    return { ok: true };
  });
}
