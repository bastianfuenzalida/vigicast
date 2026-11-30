import { eq } from 'drizzle-orm';
import { randomInt } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import type { Logger } from 'pino';
import type { WebSocket } from 'ws';
import type { DB } from '../db/client.js';
import { playlistItems, screens } from '../db/schema.js';
import { randomToken, sha256 } from '../lib/crypto.js';
import { notFound } from '../lib/errors.js';
import type { RuleRuntime } from '../rules/runtime.js';
import type { ScreenDisplay } from '../rules/engine.js';
import type { SettingsService } from '../settings/service.js';
import { brandingPayload, buildPlayerConfig, buildShowCommand, screenCameras } from './config.js';

export const PLAYER_COOKIE = 'vc_player';
const HELLO_TIMEOUT_MS = 10_000;
const STALE_MS = 50_000;

interface Conn {
  socket: WebSocket;
  ip: string;
  screenId: number | null;
  code: string | null;
  lastMsgAt: number;
  connectedAt: number;
}

export interface ScreenRuntime {
  online: boolean;
  ip?: string;
  connectedAt?: number;
  lastHeartbeat?: number;
  status?: Record<string, unknown>;
  showing?: { cameraIds: number[]; ruleId: number | null } | null;
}

export type ScreenCommand =
  | { type: 'reload' }
  | { type: 'identify' }
  | { type: 'hide_camera' }
  | {
      type: 'show_camera';
      cameraId: number;
      mode?: 'full' | 'pip';
      viewMode?: 'live' | 'annotated';
      fitMode?: 'contain' | 'cover' | 'fill' | 'adapt';
      durationSeconds?: number;
    };

function parseCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return undefined;
}

export class PlayerHub {
  private pending = new Map<string, Conn>();
  private conns = new Map<number, Conn>();
  private runtime = new Map<number, ScreenRuntime>();
  /** Cameras a screen was told to show directly (panel test), allowed in the live proxy. */
  private directCameras = new Map<number, { cameraId: number; timer: NodeJS.Timeout | null }>();
  private sweepTimer: NodeJS.Timeout;

  constructor(
    private readonly db: DB,
    private readonly settings: SettingsService,
    private readonly rules: RuleRuntime,
    private readonly log: Logger,
  ) {
    this.sweepTimer = setInterval(() => this.sweep(), 15_000);
  }

  close() {
    clearInterval(this.sweepTimer);
    for (const c of [...this.conns.values(), ...this.pending.values()])
      c.socket.close(1001, 'shutdown');
  }

  // ---------------------------------------------------------------- connection lifecycle

  handle(socket: WebSocket, req: FastifyRequest) {
    const conn: Conn = {
      socket,
      ip: req.ip,
      screenId: null,
      code: null,
      lastMsgAt: Date.now(),
      connectedAt: Date.now(),
    };
    const cookieToken = parseCookie(req.headers.cookie, PLAYER_COOKIE);
    const helloTimer = setTimeout(() => {
      if (!conn.screenId && !conn.code) socket.close(4001, 'hello_timeout');
    }, HELLO_TIMEOUT_MS);

    socket.on('message', (raw) => {
      conn.lastMsgAt = Date.now();
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      switch (msg.type) {
        case 'hello':
          clearTimeout(helloTimer);
          this.onHello(conn, msg, cookieToken);
          break;
        case 'heartbeat':
          this.onHeartbeat(conn, msg);
          break;
        case 'ping':
          this.send(conn, { type: 'pong', ts: Date.now() });
          break;
      }
    });
    socket.on('close', () => {
      clearTimeout(helloTimer);
      if (conn.code) this.pending.delete(conn.code);
      if (conn.screenId && this.conns.get(conn.screenId) === conn) {
        this.conns.delete(conn.screenId);
        this.runtime.set(conn.screenId, { ...this.runtime.get(conn.screenId), online: false });
        this.log.info({ screenId: conn.screenId }, 'Screen disconnected');
      }
    });
    socket.on('error', () => undefined);
  }

  private onHello(conn: Conn, msg: Record<string, unknown>, cookieToken?: string) {
    const token = (typeof msg.token === 'string' && msg.token) || cookieToken;
    if (token) {
      const screen = this.db
        .select()
        .from(screens)
        .where(eq(screens.tokenHash, sha256(token)))
        .get();
      if (screen) {
        if (typeof msg.version === 'string') {
          this.db
            .update(screens)
            .set({ version: msg.version.slice(0, 40) })
            .where(eq(screens.id, screen.id))
            .run();
        }
        this.attach(conn, screen.id);
        return;
      }
      this.send(conn, { type: 'unpaired' });
    }
    this.startPairing(conn);
  }

  private startPairing(conn: Conn) {
    let code: string;
    do code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    while (this.pending.has(code));
    conn.code = code;
    this.pending.set(code, conn);
    this.send(conn, { type: 'pairing', code, branding: brandingPayload(this.settings.get()) });
  }

  private attach(conn: Conn, screenId: number) {
    const existing = this.conns.get(screenId);
    if (existing && existing !== conn) existing.socket.close(4002, 'replaced');
    conn.screenId = screenId;
    this.conns.set(screenId, conn);
    this.runtime.set(screenId, {
      ...this.runtime.get(screenId),
      online: true,
      ip: conn.ip,
      connectedAt: Date.now(),
    });
    this.db.update(screens).set({ lastSeenAt: Date.now() }).where(eq(screens.id, screenId)).run();
    this.log.info({ screenId, ip: conn.ip }, 'Screen connected');
    this.sendConfig(screenId);
    const display = this.rules.displayFor(screenId);
    if (display) this.setDisplay(screenId, display);
  }

  private onHeartbeat(conn: Conn, msg: Record<string, unknown>) {
    if (!conn.screenId) return;
    const status = { ...msg } as Record<string, unknown>;
    delete status.type;
    const ts = Date.now();
    this.runtime.set(conn.screenId, {
      ...this.runtime.get(conn.screenId),
      online: true,
      lastHeartbeat: ts,
      status,
    });
    this.db
      .update(screens)
      .set({ lastSeenAt: ts, lastStatus: status })
      .where(eq(screens.id, conn.screenId))
      .run();
  }

  private sweep() {
    const now = Date.now();
    for (const c of this.conns.values()) if (now - c.lastMsgAt > STALE_MS) c.socket.terminate();
    for (const c of this.pending.values()) {
      if (now - c.connectedAt > 15 * 60_000) c.socket.close(4003, 'pairing_expired');
    }
  }

  // ---------------------------------------------------------------- pairing

  pair(code: string, data: { name: string; location?: string | null; playlistId?: number | null }) {
    const conn = this.pending.get(code.trim());
    if (!conn) throw notFound('pairing_code_invalid');
    const token = randomToken(32);
    const screen = this.db
      .insert(screens)
      .values({
        name: data.name,
        location: data.location ?? null,
        playlistId: data.playlistId ?? null,
        tokenHash: sha256(token),
      })
      .returning()
      .get();
    this.pending.delete(code);
    conn.code = null;
    this.send(conn, { type: 'paired', token, screenId: screen.id });
    this.attach(conn, screen.id);
    return screen;
  }

  // ---------------------------------------------------------------- outbound

  private send(conn: Conn, msg: unknown) {
    if (conn.socket.readyState === conn.socket.OPEN) conn.socket.send(JSON.stringify(msg));
  }

  sendTo(screenId: number, msg: unknown): boolean {
    const conn = this.conns.get(screenId);
    if (!conn) return false;
    this.send(conn, msg);
    return true;
  }

  sendConfig(screenId: number) {
    const cfg = buildPlayerConfig(this.db, this.settings.get(), screenId);
    if (cfg) this.sendTo(screenId, cfg);
  }

  pushAllConfigs() {
    for (const id of this.conns.keys()) this.sendConfig(id);
  }

  pushConfigForPlaylist(playlistId: number) {
    const ids = this.db
      .select({ id: screens.id })
      .from(screens)
      .where(eq(screens.playlistId, playlistId))
      .all();
    for (const { id } of ids) this.sendConfig(id);
  }

  pushConfigForMedia(mediaId: number) {
    const pls = new Set(
      this.db
        .select({ p: playlistItems.playlistId })
        .from(playlistItems)
        .where(eq(playlistItems.mediaId, mediaId))
        .all()
        .map((r) => r.p),
    );
    for (const p of pls) this.pushConfigForPlaylist(p);
  }

  /** Called by the rule runtime whenever the engine decides what a screen shows. */
  setDisplay(screenId: number, display: ScreenDisplay | null) {
    if (this.directCameras.has(screenId) && display === null) return; // a panel test is on screen
    const rt = this.runtime.get(screenId) ?? { online: false };
    rt.showing = display ? { cameraIds: display.cameraIds, ruleId: display.ruleId } : null;
    this.runtime.set(screenId, rt);
    if (display) this.sendTo(screenId, buildShowCommand(this.db, this.settings.get(), display));
    else this.sendTo(screenId, { type: 'hide_camera' });
  }

  command(screenId: number, cmd: ScreenCommand): boolean {
    const screen = this.db.select().from(screens).where(eq(screens.id, screenId)).get();
    if (!screen) throw notFound('screen_not_found');
    switch (cmd.type) {
      case 'reload':
        return this.sendTo(screenId, { type: 'reload' });
      case 'identify':
        return this.sendTo(screenId, { type: 'identify', name: screen.name, durationMs: 5000 });
      case 'hide_camera': {
        const d = this.directCameras.get(screenId);
        if (d?.timer) clearTimeout(d.timer);
        this.directCameras.delete(screenId);
        const display = this.rules.displayFor(screenId);
        this.setDisplay(screenId, display);
        return true;
      }
      case 'show_camera': {
        const prev = this.directCameras.get(screenId);
        if (prev?.timer) clearTimeout(prev.timer);
        const timer = cmd.durationSeconds
          ? setTimeout(
              () => this.command(screenId, { type: 'hide_camera' }),
              cmd.durationSeconds * 1000,
            )
          : null;
        this.directCameras.set(screenId, { cameraId: cmd.cameraId, timer });
        const show = buildShowCommand(this.db, this.settings.get(), {
          ruleId: 0,
          mode: cmd.mode ?? 'full',
          pipPosition: 'br',
          pipSize: 35,
          cameraIds: [cmd.cameraId],
          bannerText: null,
          sound: 'none',
          pauseAds: false,
          viewMode: cmd.viewMode ?? 'live',
          fitMode: cmd.fitMode ?? 'cover',
        });
        const rt = this.runtime.get(screenId) ?? { online: false };
        rt.showing = { cameraIds: [cmd.cameraId], ruleId: null };
        this.runtime.set(screenId, rt);
        return this.sendTo(screenId, show);
      }
    }
  }

  /** Tells a deleted screen to forget its token and go back to pairing. */
  unpair(screenId: number) {
    const conn = this.conns.get(screenId);
    if (conn) {
      this.send(conn, { type: 'unpaired' });
      conn.screenId = null;
      this.conns.delete(screenId);
      this.startPairing(conn);
    }
    this.runtime.delete(screenId);
  }

  // ---------------------------------------------------------------- queries

  runtimeOf(screenId: number): ScreenRuntime {
    return this.runtime.get(screenId) ?? { online: false };
  }

  onlineCount(): number {
    return this.conns.size;
  }

  pendingCodes(): string[] {
    return [...this.pending.keys()];
  }

  /** Resolves a player token to a screen id (used by the live proxy). */
  screenIdForToken(token: string | undefined): number | null {
    if (!token) return null;
    const s = this.db
      .select({ id: screens.id })
      .from(screens)
      .where(eq(screens.tokenHash, sha256(token)))
      .get();
    return s?.id ?? null;
  }

  canScreenView(screenId: number, cameraId: number): boolean {
    if (this.directCameras.get(screenId)?.cameraId === cameraId) return true;
    return screenCameras(this.db, screenId).some((c) => c.id === cameraId);
  }

  static tokenFromRequest(req: FastifyRequest): string | undefined {
    const q = (req.query as Record<string, string | undefined>)?.token;
    return q || parseCookie(req.headers.cookie, PLAYER_COOKIE);
  }
}
