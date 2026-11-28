import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';
import type { Logger } from 'pino';
import type { DB } from '../db/client.js';
import { media } from '../db/schema.js';
import type { Bus } from '../lib/bus.js';
import { badRequest } from '../lib/errors.js';
import type { Ffmpeg } from '../lib/ffmpeg.js';

export type MediaRow = typeof media.$inferSelect;

const VIDEO_EXT = new Set([
  '.mp4',
  '.mov',
  '.m4v',
  '.mkv',
  '.webm',
  '.avi',
  '.mpg',
  '.mpeg',
  '.wmv',
  '.ts',
]);
const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp']);

export function classify(fileName: string, mime?: string): 'video' | 'image' | null {
  const ext = path.extname(fileName).toLowerCase();
  if (VIDEO_EXT.has(ext) || mime?.startsWith('video/')) return 'video';
  if (IMAGE_EXT.has(ext) || mime?.startsWith('image/')) return 'image';
  return null;
}

/** Fit inside 1920x1080 keeping aspect ratio, never upscale, even dimensions. */
const SCALE_1080 =
  "scale='min(1920,iw)':'min(1080,ih)':force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2";

export class MediaService {
  private queue: number[] = [];
  private running = false;
  readonly publicDir: string;
  readonly filesDir: string;
  readonly thumbsDir: string;
  readonly tmpDir: string;

  constructor(
    private readonly db: DB,
    private readonly ffmpeg: Ffmpeg,
    private readonly bus: Bus,
    mediaDir: string,
    private readonly log: Logger,
  ) {
    this.publicDir = path.join(mediaDir, 'public');
    this.filesDir = path.join(this.publicDir, 'files');
    this.thumbsDir = path.join(this.publicDir, 'thumbs');
    this.tmpDir = path.join(mediaDir, 'tmp');
    for (const d of [this.filesDir, this.thumbsDir, this.tmpDir])
      fs.mkdirSync(d, { recursive: true });
  }

  /** Re-queue uploads interrupted by a restart. */
  resume() {
    const stuck = this.db.select().from(media).where(eq(media.status, 'processing')).all();
    for (const m of stuck) {
      if (this.findTmp(m.uuid)) this.enqueue(m.id);
      else
        this.db
          .update(media)
          .set({ status: 'error', error: 'interrupted' })
          .where(eq(media.id, m.id))
          .run();
    }
  }

  async ingest(
    stream: Readable & { truncated?: boolean },
    originalName: string,
    mime: string | undefined,
    userId: number | null,
  ): Promise<MediaRow> {
    const kind = classify(originalName, mime);
    if (!kind) {
      stream.resume();
      throw badRequest('unsupported_file_type');
    }
    const uuid = randomUUID();
    const ext = path.extname(originalName).toLowerCase() || '.bin';
    const tmp = path.join(this.tmpDir, uuid + ext);
    await pipeline(stream, fs.createWriteStream(tmp));
    if (stream.truncated) {
      fs.rmSync(tmp, { force: true });
      throw badRequest('file_too_large');
    }
    const row = this.db
      .insert(media)
      .values({
        uuid,
        kind,
        originalName: originalName.slice(0, 255),
        mime,
        status: 'processing',
        sizeBytes: fs.statSync(tmp).size,
        uploadedBy: userId,
      })
      .returning()
      .get();
    this.enqueue(row.id);
    return row;
  }

  enqueue(id: number) {
    this.queue.push(id);
    void this.drain();
  }

  private findTmp(uuid: string): string | null {
    const f = fs.readdirSync(this.tmpDir).find((n) => n.startsWith(uuid));
    return f ? path.join(this.tmpDir, f) : null;
  }

  private async drain() {
    if (this.running) return;
    this.running = true;
    try {
      while (this.queue.length) {
        const id = this.queue.shift()!;
        await this.process(id);
      }
    } finally {
      this.running = false;
    }
  }

  private async process(id: number) {
    const row = this.db.select().from(media).where(eq(media.id, id)).get();
    if (!row) return;
    const tmp = this.findTmp(row.uuid);
    if (!tmp) return;
    const started = Date.now();
    try {
      const isPng = path.extname(tmp).toLowerCase() === '.png';
      const outName =
        row.kind === 'video' ? `${row.uuid}.mp4` : `${row.uuid}.${isPng ? 'png' : 'jpg'}`;
      const out = path.join(this.filesDir, outName);
      const thumbName = `${row.uuid}.jpg`;
      const thumb = path.join(this.thumbsDir, thumbName);

      if (row.kind === 'video') {
        await this.ffmpeg.exec([
          '-i',
          tmp,
          '-map',
          '0:v:0',
          '-map',
          '0:a:0?',
          '-vf',
          SCALE_1080,
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-crf',
          '23',
          '-profile:v',
          'high',
          '-level',
          '4.1',
          '-pix_fmt',
          'yuv420p',
          '-c:a',
          'aac',
          '-b:a',
          '128k',
          '-ac',
          '2',
          '-movflags',
          '+faststart',
          out,
        ]);
        await this.ffmpeg
          .exec(['-ss', '1', '-i', out, '-frames:v', '1', '-vf', 'scale=320:-2', thumb])
          .catch(() =>
            this.ffmpeg.exec(['-i', out, '-frames:v', '1', '-vf', 'scale=320:-2', thumb]),
          );
      } else {
        await this.ffmpeg.exec([
          '-i',
          tmp,
          '-frames:v',
          '1',
          '-vf',
          SCALE_1080,
          ...(isPng ? [] : ['-q:v', '3']),
          out,
        ]);
        await this.ffmpeg.exec(['-i', out, '-frames:v', '1', '-vf', 'scale=320:-2', thumb]);
      }

      const probe = await this.ffmpeg.probe(out);
      const v = probe.streams.find((s) => s.type === 'video');
      this.db
        .update(media)
        .set({
          status: 'ready',
          fileName: outName,
          thumbName,
          mime: row.kind === 'video' ? 'video/mp4' : isPng ? 'image/png' : 'image/jpeg',
          sizeBytes: fs.statSync(out).size,
          durationMs: row.kind === 'video' ? (probe.durationMs ?? null) : null,
          width: v?.width ?? null,
          height: v?.height ?? null,
          error: null,
        })
        .where(eq(media.id, id))
        .run();
      this.log.info({ mediaId: id, ms: Date.now() - started }, 'Media processed');
      this.bus.emit('media:ready', id);
    } catch (e) {
      this.log.error({ mediaId: id, err: (e as Error).message }, 'Media processing failed');
      this.db
        .update(media)
        .set({ status: 'error', error: (e as Error).message.slice(0, 500) })
        .where(eq(media.id, id))
        .run();
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }

  remove(row: MediaRow) {
    if (row.fileName) fs.rmSync(path.join(this.filesDir, row.fileName), { force: true });
    if (row.thumbName) fs.rmSync(path.join(this.thumbsDir, row.thumbName), { force: true });
    const tmp = this.findTmp(row.uuid);
    if (tmp) fs.rmSync(tmp, { force: true });
    this.db.delete(media).where(eq(media.id, row.id)).run();
  }
}
