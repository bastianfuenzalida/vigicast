import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { count, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { users } from '../db/schema.js';
import { audit } from '../auth/audit.js';
import { requireUser, currentUser } from '../auth/guards.js';
import { hashPassword, SESSION_COOKIE, SESSION_TTL_MS, verifyPassword } from '../auth/sessions.js';
import { conflict, unauthorized } from '../lib/errors.js';
import { isValidTimeZone } from '../lib/schedule.js';
import { brandingPayload } from '../players/config.js';
import { parse } from './util.js';

export const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9._-]{3,32}$/, 'username_format');
export const passwordSchema = z.string().min(8).max(200);

export function cookieSecure(ctx: AppContext, req: FastifyRequest): boolean {
  if (ctx.env.COOKIE_SECURE === 'true') return true;
  if (ctx.env.COOKIE_SECURE === 'false') return false;
  return req.protocol === 'https';
}

export function setSessionCookie(
  ctx: AppContext,
  req: FastifyRequest,
  reply: FastifyReply,
  token: string,
) {
  reply.setCookie(SESSION_COOKIE, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'strict',
    secure: cookieSecure(ctx, req),
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  });
}

const userCount = (ctx: AppContext) => ctx.db.select({ n: count() }).from(users).get()?.n ?? 0;

export function authRoutes(app: FastifyInstance, ctx: AppContext) {
  /** Public: branding for login/pairing screens + whether the setup wizard must run. */
  app.get('/api/public/info', async () => ({
    ...brandingPayload(ctx.settings.get()),
    setupRequired: userCount(ctx) === 0,
    version: ctx.version,
  }));

  app.post('/api/setup', async (req, reply) => {
    if (userCount(ctx) > 0) throw conflict('setup_already_done');
    const body = parse(
      z.object({
        admin: z.object({
          username: usernameSchema,
          password: passwordSchema,
          displayName: z.string().max(80).optional(),
        }),
        siteName: z.string().trim().min(1).max(100),
        timezone: z
          .string()
          .refine(isValidTimeZone, 'invalid_timezone')
          .default('America/Santiago'),
        language: z.enum(['es', 'en']).default('es'),
        branding: z
          .object({
            productName: z.string().trim().min(1).max(60),
            primaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/),
            accentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/),
          })
          .partial()
          .default({}),
      }),
      req.body,
    );
    const passwordHash = await hashPassword(body.admin.password);
    // Re-check after the async hash to avoid a double-submit race.
    if (userCount(ctx) > 0) throw conflict('setup_already_done');
    const user = ctx.db
      .insert(users)
      .values({
        username: body.admin.username,
        displayName: body.admin.displayName ?? null,
        passwordHash,
        role: 'admin',
      })
      .returning()
      .get();
    ctx.settings.update({
      siteName: body.siteName,
      timezone: body.timezone,
      language: body.language,
      branding: body.branding,
      setupCompleted: true,
    });
    const token = ctx.sessions.create(user.id, req.ip, req.headers['user-agent']);
    setSessionCookie(ctx, req, reply, token);
    req.user = {
      id: user.id,
      username: user.username,
      displayName: user.displayName,
      role: 'admin',
      sessionId: '',
    };
    audit(ctx.db, req, 'setup', 'system');
    return { ok: true };
  });

  app.post(
    '/api/auth/login',
    { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const body = parse(
        z.object({ username: z.string().min(1).max(64), password: z.string().min(1).max(200) }),
        req.body,
      );
      const user = await ctx.sessions.authenticate(body.username, body.password);
      if (!user) {
        audit(ctx.db, null, 'login_failed', 'user', null, { username: body.username, ip: req.ip });
        throw unauthorized('invalid_credentials');
      }
      // Phase 2: if user.totpEnabled, require a TOTP code here.
      const token = ctx.sessions.create(user.id, req.ip, req.headers['user-agent']);
      setSessionCookie(ctx, req, reply, token);
      return {
        id: user.id,
        username: user.username,
        displayName: user.displayName,
        role: user.role,
      };
    },
  );

  app.post('/api/auth/logout', async (req, reply) => {
    ctx.sessions.destroy(req.cookies[SESSION_COOKIE]);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/api/auth/me', { preHandler: requireUser }, async (req) => {
    const u = currentUser(req);
    return { id: u.id, username: u.username, displayName: u.displayName, role: u.role };
  });

  app.put('/api/auth/password', { preHandler: requireUser }, async (req) => {
    const u = currentUser(req);
    const body = parse(z.object({ current: z.string(), password: passwordSchema }), req.body);
    const row = ctx.db.select().from(users).where(eq(users.id, u.id)).get();
    if (!row || !(await verifyPassword(body.current, row.passwordHash)))
      throw unauthorized('invalid_credentials');
    ctx.db
      .update(users)
      .set({ passwordHash: await hashPassword(body.password) })
      .where(eq(users.id, u.id))
      .run();
    ctx.sessions.destroyForUser(u.id, u.sessionId);
    audit(ctx.db, req, 'password_change', 'user', u.id);
    return { ok: true };
  });
}
