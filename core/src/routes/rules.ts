import type { FastifyInstance } from 'fastify';
import { asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { cameras, ruleScreens, ruleSources, rules, screens, zones } from '../db/schema.js';
import { audit } from '../auth/audit.js';
import { requireAdmin, requireUser } from '../auth/guards.js';
import { badRequest, notFound } from '../lib/errors.js';
import { getId, parse, scheduleSchema } from './util.js';

const ruleBody = z.object({
  name: z.string().trim().min(1).max(80),
  enabled: z.boolean().default(true),
  mode: z.enum(['full', 'pip', 'split']).default('pip'),
  pipPosition: z.enum(['tl', 'tr', 'bl', 'br']).default('br'),
  pipSize: z.number().int().min(15).max(70).default(35),
  dwellSeconds: z.number().int().min(0).max(3600).default(8),
  cooldownSeconds: z.number().int().min(0).max(3600).default(0),
  priority: z.number().int().min(-100).max(100).default(0),
  schedule: scheduleSchema.default(null),
  bannerText: z.string().max(200).nullable().default(null),
  sound: z.enum(['none', 'chime', 'beep']).default('none'),
  pauseAds: z.boolean().default(false),
  prewarm: z.boolean().default(true),
  /** 0 = no limit. */
  maxShowSeconds: z.number().int().min(0).max(86_400).default(300),
  viewMode: z.enum(['live', 'annotated']).default('live'),
  fitMode: z.enum(['contain', 'cover', 'fill', 'adapt']).default('cover'),
  sources: z
    .array(
      z.object({ cameraId: z.number().int(), zoneId: z.number().int().nullable().default(null) }),
    )
    .min(1)
    .max(64),
  screenIds: z.array(z.number().int()).min(1).max(64),
});

export function ruleRoutes(app: FastifyInstance, ctx: AppContext) {
  const view = (r: typeof rules.$inferSelect) => ({
    ...r,
    sources: ctx.db
      .select({ cameraId: ruleSources.cameraId, zoneId: ruleSources.zoneId })
      .from(ruleSources)
      .where(eq(ruleSources.ruleId, r.id))
      .all(),
    screenIds: ctx.db
      .select({ id: ruleScreens.screenId })
      .from(ruleScreens)
      .where(eq(ruleScreens.ruleId, r.id))
      .all()
      .map((s) => s.id),
  });

  const validateRefs = (b: z.infer<typeof ruleBody>) => {
    for (const s of b.sources) {
      if (!ctx.db.select().from(cameras).where(eq(cameras.id, s.cameraId)).get())
        throw badRequest('camera_not_found');
      if (s.zoneId !== null) {
        const z = ctx.db.select().from(zones).where(eq(zones.id, s.zoneId)).get();
        if (!z || z.cameraId !== s.cameraId) throw badRequest('zone_not_found');
      }
    }
    for (const id of b.screenIds)
      if (!ctx.db.select().from(screens).where(eq(screens.id, id)).get())
        throw badRequest('screen_not_found');
  };

  const save = (id: number | null, b: z.infer<typeof ruleBody>) => {
    validateRefs(b);
    const { sources, screenIds, ...fields } = b;
    let ruleId = id;
    ctx.sqlite.transaction(() => {
      if (ruleId === null) ruleId = ctx.db.insert(rules).values(fields).returning().get().id;
      else
        ctx.db
          .update(rules)
          .set({ ...fields, updatedAt: Date.now() })
          .where(eq(rules.id, ruleId))
          .run();
      ctx.db.delete(ruleSources).where(eq(ruleSources.ruleId, ruleId)).run();
      ctx.db.delete(ruleScreens).where(eq(ruleScreens.ruleId, ruleId)).run();
      const uniqSources = [
        ...new Map(sources.map((s) => [`${s.cameraId}:${s.zoneId}`, s])).values(),
      ];
      for (const s of uniqSources)
        ctx.db.insert(ruleSources).values({ ruleId, cameraId: s.cameraId, zoneId: s.zoneId }).run();
      for (const sid of new Set(screenIds))
        ctx.db.insert(ruleScreens).values({ ruleId, screenId: sid }).run();
    })();
    ctx.bus.emit('rules:changed');
    return view(ctx.db.select().from(rules).where(eq(rules.id, ruleId!)).get()!);
  };

  app.get('/api/rules', { preHandler: requireUser }, async () =>
    ctx.db.select().from(rules).orderBy(asc(rules.name)).all().map(view),
  );

  app.get('/api/rules/:id', { preHandler: requireUser }, async (req) => {
    const r = ctx.db
      .select()
      .from(rules)
      .where(eq(rules.id, getId(req)))
      .get();
    if (!r) throw notFound('rule_not_found');
    return view(r);
  });

  app.post('/api/rules', { preHandler: requireAdmin }, async (req) => {
    const r = save(null, parse(ruleBody, req.body));
    audit(ctx.db, req, 'create', 'rule', r.id, { name: r.name });
    return r;
  });

  app.put('/api/rules/:id', { preHandler: requireAdmin }, async (req) => {
    const id = getId(req);
    if (!ctx.db.select().from(rules).where(eq(rules.id, id)).get())
      throw notFound('rule_not_found');
    const r = save(id, parse(ruleBody, req.body));
    audit(ctx.db, req, 'update', 'rule', id, { name: r.name });
    return r;
  });

  app.delete('/api/rules/:id', { preHandler: requireAdmin }, async (req) => {
    const id = getId(req);
    ctx.db.delete(rules).where(eq(rules.id, id)).run();
    audit(ctx.db, req, 'delete', 'rule', id);
    ctx.bus.emit('rules:changed');
    return { ok: true };
  });

  // ------------------------------------------------------------------ triggers

  app.get('/api/triggers', { preHandler: requireUser }, async () => ctx.triggers.status());

  /** Manual trigger: behaves exactly like a detection on the camera (goes through the rules). */
  app.post('/api/triggers/manual', { preHandler: requireUser }, async (req) => {
    const b = parse(
      z.object({
        cameraId: z.number().int(),
        durationSeconds: z.number().int().min(1).max(600).default(10),
        release: z.boolean().default(false),
      }),
      req.body,
    );
    ctx.cameras.get(b.cameraId);
    if (b.release) ctx.manual.release(b.cameraId);
    else ctx.manual.fire(b.cameraId, b.durationSeconds);
    audit(ctx.db, req, b.release ? 'manual_release' : 'manual_trigger', 'camera', b.cameraId);
    const targeted = ctx.db
      .select({ id: ruleSources.ruleId })
      .from(ruleSources)
      .where(eq(ruleSources.cameraId, b.cameraId))
      .all().length;
    return { ok: true, matchingRules: targeted };
  });
}
