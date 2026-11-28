import bcrypt from 'bcryptjs';
import { and, eq, gt, lt } from 'drizzle-orm';
import type { DB } from '../db/client.js';
import { sessions, users, type Role } from '../db/schema.js';
import { randomToken, sha256 } from '../lib/crypto.js';

export const SESSION_COOKIE = 'vc_session';
export const SESSION_TTL_MS = 7 * 24 * 3600_000;
const TOUCH_INTERVAL_MS = 5 * 60_000;

export interface SessionUser {
  id: number;
  username: string;
  displayName: string | null;
  role: Role;
  sessionId: string;
}

export const hashPassword = (plain: string) => bcrypt.hash(plain, 12);
export const verifyPassword = (plain: string, hash: string) => bcrypt.compare(plain, hash);

/** Constant-time-ish dummy compare to avoid user enumeration via timing. */
const DUMMY_HASH = bcrypt.hashSync('vigicast-dummy-password', 10);

export class SessionStore {
  constructor(private readonly db: DB) {}

  async authenticate(username: string, password: string) {
    const user = this.db
      .select()
      .from(users)
      .where(eq(users.username, username.trim().toLowerCase()))
      .get();
    if (!user || user.disabled) {
      await verifyPassword(password, DUMMY_HASH);
      return null;
    }
    return (await verifyPassword(password, user.passwordHash)) ? user : null;
  }

  create(userId: number, ip?: string, userAgent?: string): string {
    const token = randomToken(32);
    const ts = Date.now();
    this.db
      .insert(sessions)
      .values({
        id: sha256(token),
        userId,
        createdAt: ts,
        lastSeenAt: ts,
        expiresAt: ts + SESSION_TTL_MS,
        ip,
        userAgent: userAgent?.slice(0, 300),
      })
      .run();
    this.db.update(users).set({ lastLoginAt: ts }).where(eq(users.id, userId)).run();
    return token;
  }

  validate(token: string | undefined): SessionUser | null {
    if (!token) return null;
    const id = sha256(token);
    const ts = Date.now();
    const row = this.db
      .select({ s: sessions, u: users })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(and(eq(sessions.id, id), gt(sessions.expiresAt, ts)))
      .get();
    if (!row || row.u.disabled) return null;
    if (ts - row.s.lastSeenAt > TOUCH_INTERVAL_MS) {
      this.db
        .update(sessions)
        .set({ lastSeenAt: ts, expiresAt: ts + SESSION_TTL_MS })
        .where(eq(sessions.id, id))
        .run();
    }
    return {
      id: row.u.id,
      username: row.u.username,
      displayName: row.u.displayName,
      role: row.u.role,
      sessionId: id,
    };
  }

  destroy(token: string | undefined) {
    if (token)
      this.db
        .delete(sessions)
        .where(eq(sessions.id, sha256(token)))
        .run();
  }

  destroyForUser(userId: number, exceptSessionId?: string) {
    const all = this.db
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.userId, userId))
      .all();
    for (const s of all)
      if (s.id !== exceptSessionId) this.db.delete(sessions).where(eq(sessions.id, s.id)).run();
  }

  purgeExpired() {
    this.db.delete(sessions).where(lt(sessions.expiresAt, Date.now())).run();
  }
}
