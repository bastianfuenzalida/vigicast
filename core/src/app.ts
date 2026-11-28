import Fastify, { type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import fs from 'node:fs';
import path from 'node:path';
import type { AppContext } from './context.js';
import { SESSION_COOKIE } from './auth/sessions.js';
import { HttpError } from './lib/errors.js';
import { registerAnnotatedProxy } from './live/annotated.js';
import { canViewCamera, registerLiveProxy } from './live/proxy.js';
import { cameraKey } from './frigate/generator.js';
import { authRoutes } from './routes/auth.js';
import { cameraRoutes } from './routes/cameras.js';
import { mediaRoutes } from './routes/media.js';
import { playlistRoutes } from './routes/playlists.js';
import { recorderRoutes } from './routes/recorders.js';
import { ruleRoutes } from './routes/rules.js';
import { screenRoutes } from './routes/screens.js';
import { systemRoutes } from './routes/system.js';
import { userRoutes } from './routes/users.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export async function buildApp(ctx: AppContext): Promise<FastifyInstance> {
  const app = Fastify({
    loggerInstance: ctx.log as FastifyBaseLogger,
    trustProxy: true,
    bodyLimit: 2 * 1024 * 1024,
    disableRequestLogging: ctx.env.LOG_LEVEL !== 'debug' && ctx.env.LOG_LEVEL !== 'trace',
  });

  await app.register(cookie);
  await app.register(rateLimit, { global: false });
  await app.register(multipart, { limits: { files: 1, fields: 10 } });
  await app.register(websocket, { options: { maxPayload: 1024 * 1024 } });

  app.decorateRequest('user', null);

  app.addHook('onRequest', async (req, reply) => {
    req.user = ctx.sessions.validate(req.cookies[SESSION_COOKIE]);
    // CSRF defence in depth (cookies are SameSite=Strict): reject cross-origin state changes.
    if (!SAFE_METHODS.has(req.method) && req.url.startsWith('/api/')) {
      const origin = req.headers.origin;
      if (origin) {
        let host: string | null = null;
        try {
          host = new URL(origin).host;
        } catch {
          /* invalid */
        }
        if (host !== req.headers.host) return reply.code(403).send({ error: 'bad_origin' });
      }
    }
  });

  app.addHook('onSend', async (_req, reply, payload) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'same-origin');
    reply.header('x-frame-options', 'SAMEORIGIN');
    return payload;
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) {
      return reply
        .code(err.statusCode)
        .send({ error: err.code, message: err.message, details: err.details });
    }
    const e = err as Error & { statusCode?: number; code?: string };
    if (e.statusCode === 429)
      return reply.code(429).send({ error: 'rate_limited', message: e.message });
    if (e.code === 'FST_REQ_FILE_TOO_LARGE')
      return reply.code(413).send({ error: 'file_too_large' });
    if (e.statusCode && e.statusCode < 500)
      return reply.code(e.statusCode).send({ error: e.code ?? 'bad_request', message: e.message });
    req.log.error({ err }, 'Unhandled error');
    return reply.code(500).send({ error: 'internal_error' });
  });

  app.get('/healthz', async () => ({ ok: true, version: ctx.version }));

  authRoutes(app, ctx);
  userRoutes(app, ctx);
  recorderRoutes(app, ctx);
  cameraRoutes(app, ctx);
  screenRoutes(app, ctx);
  mediaRoutes(app, ctx);
  playlistRoutes(app, ctx);
  ruleRoutes(app, ctx);
  systemRoutes(app, ctx);

  app.get('/ws/player', { websocket: true }, (socket, req) => ctx.players.handle(socket, req));
  registerLiveProxy(app, ctx);
  registerAnnotatedProxy(app, {
    frigateUrl: ctx.env.FRIGATE_URL,
    maxPerCamera: ctx.env.ANNOTATED_MAX_PER_CAMERA,
    authorize: (req, cameraId) => canViewCamera(ctx, req, cameraId),
    resolveCamera: (cameraId) => {
      const cam = ctx.cameras.list().find((c) => c.id === cameraId);
      if (!cam || !cam.enabled) return null;
      return {
        key: cameraKey(cam.id),
        fps: cam.annotatedFps,
        height: Math.min(cam.detectHeight ?? 480, 720),
      };
    },
  });

  // ------------------------------------------------------------------ static files
  const brandingDir = path.join(ctx.env.dataDir, 'branding');
  fs.mkdirSync(brandingDir, { recursive: true });
  fs.mkdirSync(ctx.media.publicDir, { recursive: true });
  const hasAdmin = fs.existsSync(path.join(ctx.env.adminDir, 'index.html'));

  // Only decorates reply.sendFile; the admin SPA is served by the handler below.
  await app.register(fastifyStatic, {
    root: hasAdmin ? ctx.env.adminDir : ctx.env.playerDir,
    serve: false,
  });
  if (hasAdmin) {
    app.get('/admin/*', (req, reply) => {
      const rel = (req.params as { '*': string })['*'];
      const file = path.join(ctx.env.adminDir, rel);
      if (
        rel &&
        file.startsWith(ctx.env.adminDir) &&
        fs.existsSync(file) &&
        fs.statSync(file).isFile()
      ) {
        const cache = rel.startsWith('assets/')
          ? 'public, max-age=31536000, immutable'
          : 'no-cache';
        return reply.header('cache-control', cache).sendFile(rel, ctx.env.adminDir);
      }
      return reply.header('cache-control', 'no-cache').sendFile('index.html', ctx.env.adminDir);
    });
  } else {
    app.log.warn(
      { dir: ctx.env.adminDir },
      'Admin build not found; /admin disabled (run npm run build -w admin)',
    );
  }

  await app.register(fastifyStatic, {
    root: ctx.env.playerDir,
    prefix: '/player/',
    decorateReply: false,
    index: 'index.html',
    cacheControl: false,
    setHeaders: (res) => res.setHeader('cache-control', 'no-cache'),
  });
  await app.register(fastifyStatic, {
    root: ctx.media.publicDir,
    prefix: '/media/',
    decorateReply: false,
    index: false,
    maxAge: '7d',
    immutable: true,
  });
  await app.register(fastifyStatic, {
    root: brandingDir,
    prefix: '/branding/',
    decorateReply: false,
    index: false,
    maxAge: '1h',
  });

  app.get('/', (_req, reply) => reply.redirect('/admin/'));
  app.get('/player', (_req, reply) => reply.redirect('/player/'));
  app.get('/admin', (_req, reply) => reply.redirect('/admin/'));

  return app;
}
