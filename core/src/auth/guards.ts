import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Role } from '../db/schema.js';
import { forbidden, unauthorized } from '../lib/errors.js';
import type { SessionUser } from './sessions.js';

declare module 'fastify' {
  interface FastifyRequest {
    user: SessionUser | null;
  }
}

export function currentUser(req: FastifyRequest): SessionUser {
  if (!req.user) throw unauthorized();
  return req.user;
}

/** preHandler: any logged-in user (admin or operator). */
export async function requireUser(req: FastifyRequest, _reply: FastifyReply) {
  if (!req.user) throw unauthorized();
}

/** preHandler factory restricting to the given roles. */
export const requireRole =
  (...roles: Role[]) =>
  async (req: FastifyRequest, _reply: FastifyReply) => {
    if (!req.user) throw unauthorized();
    if (!roles.includes(req.user.role)) throw forbidden();
  };

export const requireAdmin = requireRole('admin');
