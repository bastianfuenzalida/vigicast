import type { FastifyRequest } from 'fastify';
import { z, type ZodTypeAny } from 'zod';
import { badRequest } from '../lib/errors.js';

export function parse<T extends ZodTypeAny>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data);
  if (!r.success) throw badRequest('validation', 'Invalid input', r.error.issues);
  return r.data;
}

export const idParam = z.object({ id: z.coerce.number().int().positive() });
export const getId = (req: FastifyRequest) => parse(idParam, req.params).id;

export const point = z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)]);
export const polygon = z.array(point).min(3).max(64);

export const scheduleSchema = z
  .array(
    z.object({
      days: z.array(z.number().int().min(0).max(6)).max(7),
      from: z.string().regex(/^\d{1,2}:\d{2}$/),
      to: z.string().regex(/^\d{1,2}:\d{2}$/),
    }),
  )
  .max(20)
  .nullable();

export const port = z.coerce.number().int().min(1).max(65535);
