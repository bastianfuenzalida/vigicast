import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';

export interface AnnotatedCamera {
  /** Frigate camera name (cam{id}). */
  key: string;
  fps: number;
  /** Default output height when the client does not ask for one. */
  height: number;
}

export interface AnnotatedProxyOptions {
  /** Frigate internal API (port 5000, never published). */
  frigateUrl: string;
  maxPerCamera: number;
  authorize: (req: FastifyRequest, cameraId: number) => boolean;
  resolveCamera: (cameraId: number) => AnnotatedCamera | null;
  fetchImpl?: typeof fetch;
}

export const clampInt = (v: unknown, min: number, max: number, def: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : def;
};

/**
 * Frigate debug MJPEG URL. Parameters verified against Frigate v0.17.2
 * (MediaMjpegFeedQueryParams: fps, height, bbox, timestamp, zones, mask, motion, regions).
 * Frigate does not bound fps/height (fps=0 divides by zero), so we always clamp.
 */
export function frigateMjpegUrl(base: string, key: string, fps: number, height: number) {
  const q = new URLSearchParams({
    fps: String(clampInt(fps, 1, 10, 5)),
    height: String(clampInt(height, 120, 1080, 480)),
    bbox: '1',
    timestamp: '0',
    zones: '0',
    mask: '0',
    motion: '0',
    regions: '0',
  });
  return `${base}/api/${encodeURIComponent(key)}?${q}`;
}

/**
 * GET /live-annotated/:cameraId — streams Frigate's multipart/x-mixed-replace MJPEG with
 * bounding boxes. Same access rules as /live. The upstream request is aborted as soon as the
 * client goes away, and concurrent streams per camera are capped (each one costs Frigate CPU).
 */
export function registerAnnotatedProxy(app: FastifyInstance, opts: AnnotatedProxyOptions) {
  const doFetch = opts.fetchImpl ?? fetch;
  const active = new Map<number, number>();

  app.get<{ Params: { cameraId: string }; Querystring: { h?: string; height?: string } }>(
    '/live-annotated/:cameraId',
    async (req, reply) => {
      const cameraId = Number(req.params.cameraId);
      if (!Number.isInteger(cameraId) || cameraId <= 0) {
        return reply.code(400).send({ error: 'bad_camera' });
      }
      if (!opts.authorize(req, cameraId)) return reply.code(403).send({ error: 'forbidden' });
      const cam = opts.resolveCamera(cameraId);
      if (!cam) return reply.code(404).send({ error: 'camera_not_found' });
      if ((active.get(cameraId) ?? 0) >= opts.maxPerCamera) {
        return reply.code(503).header('retry-after', '5').send({ error: 'too_many_streams' });
      }

      active.set(cameraId, (active.get(cameraId) ?? 0) + 1);
      const ac = new AbortController();
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        const n = (active.get(cameraId) ?? 1) - 1;
        if (n > 0) active.set(cameraId, n);
        else active.delete(cameraId);
        ac.abort();
      };
      // ServerResponse 'close' fires on finish OR client disconnect (IncomingMessage 'close' is
      // unreliable for body-less GETs).
      reply.raw.on('close', release);

      const height = clampInt(req.query.height ?? req.query.h, 120, 1080, cam.height);
      let res: Response;
      try {
        res = await doFetch(frigateMjpegUrl(opts.frigateUrl, cam.key, cam.fps, height), {
          signal: ac.signal,
        });
      } catch (err) {
        release();
        req.log.warn({ cameraId, err: (err as Error).message }, 'annotated upstream unreachable');
        return reply.code(502).send({ error: 'upstream_unreachable' });
      }
      if (!res.ok || !res.body) {
        release();
        await res.body?.cancel().catch(() => undefined);
        return reply
          .code(res.status === 404 ? 404 : 502)
          .send({ error: 'upstream_error', status: res.status });
      }

      reply.hijack();
      reply.raw.writeHead(200, {
        'content-type':
          res.headers.get('content-type') ?? 'multipart/x-mixed-replace;boundary=frame',
        'cache-control': 'no-store, no-cache, must-revalidate',
        pragma: 'no-cache',
        'x-accel-buffering': 'no',
        'x-content-type-options': 'nosniff',
      });
      const body = Readable.fromWeb(res.body as unknown as WebReadableStream<Uint8Array>);
      reply.raw.on('close', () => body.destroy());
      await pipeline(body, reply.raw).catch(() => undefined);
      release();
    },
  );

  return { activeCount: (cameraId: number) => active.get(cameraId) ?? 0 };
}
