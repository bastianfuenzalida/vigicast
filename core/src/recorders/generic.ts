import net from 'node:net';
import type { RecorderDriver } from './types.js';

export function tcpCheck(host: string, port: number, timeoutMs = 5000): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = net.connect({ host, port });
    const done = (ok: boolean) => {
      sock.destroy();
      resolve(ok);
    };
    sock.setTimeout(timeoutMs, () => done(false));
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
  });
}

/** Generic recorder: no discovery; connectivity check = RTSP port reachable. */
export const genericDriver: RecorderDriver = {
  brand: 'generic',
  supportsDiscovery: false,
  defaultRtspTemplate: null,
  async testConnection(rec) {
    const ok = await tcpCheck(rec.host, rec.rtspPort);
    return ok ? { ok: true } : { ok: false, error: 'unreachable' };
  },
  async discoverChannels() {
    return [];
  },
};
