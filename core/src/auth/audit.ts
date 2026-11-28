import type { FastifyRequest } from 'fastify';
import type { DB } from '../db/client.js';
import { auditLog } from '../db/schema.js';

const SECRET_KEYS = /pass(word)?|secret|token|key/i;

function scrub(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(scrub);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [
        k,
        SECRET_KEYS.test(k) ? '***' : scrub(v),
      ]),
    );
  }
  return value;
}

export function audit(
  db: DB,
  req: FastifyRequest | null,
  action: string,
  entity: string,
  entityId?: string | number | null,
  details?: unknown,
) {
  db.insert(auditLog)
    .values({
      userId: req?.user?.id ?? null,
      username: req?.user?.username ?? null,
      action,
      entity,
      entityId: entityId == null ? null : String(entityId),
      details: details === undefined ? null : scrub(details),
      ip: req?.ip ?? null,
    })
    .run();
}
