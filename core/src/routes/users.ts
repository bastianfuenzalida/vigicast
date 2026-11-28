import type { FastifyInstance } from 'fastify';
import { and, asc, count, eq, ne } from 'drizzle-orm';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { users } from '../db/schema.js';
import { audit } from '../auth/audit.js';
import { currentUser, requireAdmin } from '../auth/guards.js';
import { hashPassword } from '../auth/sessions.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { getId, parse } from './util.js';
import { passwordSchema, usernameSchema } from './auth.js';

const publicUser = (u: typeof users.$inferSelect) => ({
  id: u.id,
  username: u.username,
  displayName: u.displayName,
  role: u.role,
  disabled: u.disabled,
  totpEnabled: u.totpEnabled,
  createdAt: u.createdAt,
  lastLoginAt: u.lastLoginAt,
});

export function userRoutes(app: FastifyInstance, ctx: AppContext) {
  const otherActiveAdmins = (excludeId: number) =>
    ctx.db
      .select({ n: count() })
      .from(users)
      .where(and(eq(users.role, 'admin'), eq(users.disabled, false), ne(users.id, excludeId)))
      .get()?.n ?? 0;

  app.get('/api/users', { preHandler: requireAdmin }, async () =>
    ctx.db.select().from(users).orderBy(asc(users.username)).all().map(publicUser),
  );

  app.post('/api/users', { preHandler: requireAdmin }, async (req) => {
    const body = parse(
      z.object({
        username: usernameSchema,
        displayName: z.string().max(80).nullish(),
        password: passwordSchema,
        role: z.enum(['admin', 'operator']),
      }),
      req.body,
    );
    if (ctx.db.select().from(users).where(eq(users.username, body.username)).get())
      throw conflict('username_taken');
    const u = ctx.db
      .insert(users)
      .values({
        username: body.username,
        displayName: body.displayName ?? null,
        role: body.role,
        passwordHash: await hashPassword(body.password),
      })
      .returning()
      .get();
    audit(ctx.db, req, 'create', 'user', u.id, { username: u.username, role: u.role });
    return publicUser(u);
  });

  app.put('/api/users/:id', { preHandler: requireAdmin }, async (req) => {
    const id = getId(req);
    const body = parse(
      z.object({
        displayName: z.string().max(80).nullish(),
        password: passwordSchema.optional(),
        role: z.enum(['admin', 'operator']).optional(),
        disabled: z.boolean().optional(),
      }),
      req.body,
    );
    const u = ctx.db.select().from(users).where(eq(users.id, id)).get();
    if (!u) throw notFound('user_not_found');
    const demoting = (body.role && body.role !== 'admin') || body.disabled === true;
    if (u.role === 'admin' && demoting && otherActiveAdmins(id) === 0)
      throw badRequest('last_admin');
    const patch: Partial<typeof users.$inferInsert> = {};
    if (body.displayName !== undefined) patch.displayName = body.displayName ?? null;
    if (body.role) patch.role = body.role;
    if (body.disabled !== undefined) patch.disabled = body.disabled;
    if (body.password) patch.passwordHash = await hashPassword(body.password);
    const updated = ctx.db.update(users).set(patch).where(eq(users.id, id)).returning().get();
    if (body.password || body.disabled || body.role)
      ctx.sessions.destroyForUser(
        id,
        id === currentUser(req).id ? currentUser(req).sessionId : undefined,
      );
    audit(ctx.db, req, 'update', 'user', id, {
      ...body,
      password: body.password ? 'changed' : undefined,
    });
    return publicUser(updated);
  });

  app.delete('/api/users/:id', { preHandler: requireAdmin }, async (req) => {
    const id = getId(req);
    if (id === currentUser(req).id) throw badRequest('cannot_delete_self');
    const u = ctx.db.select().from(users).where(eq(users.id, id)).get();
    if (!u) throw notFound('user_not_found');
    if (u.role === 'admin' && otherActiveAdmins(id) === 0) throw badRequest('last_admin');
    ctx.db.delete(users).where(eq(users.id, id)).run();
    audit(ctx.db, req, 'delete', 'user', id, { username: u.username });
    return { ok: true };
  });
}
