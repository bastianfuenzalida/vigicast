import Fastify, { type FastifyInstance } from 'fastify';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { frigateMjpegUrl, registerAnnotatedProxy } from '../src/live/annotated.js';

/** Fake Frigate: endless MJPEG on /api/cam1, records when each upstream connection closes. */
function fakeFrigate() {
  const state = { open: 0, closed: 0, lastUrl: '' };
  const server = http.createServer((req, res) => {
    state.lastUrl = req.url ?? '';
    if (!req.url?.startsWith('/api/cam1')) {
      res.writeHead(404).end('{"message":"Camera not found"}');
      return;
    }
    state.open++;
    res.writeHead(200, { 'content-type': 'multipart/x-mixed-replace;boundary=frame' });
    const jpeg = Buffer.from([0xff, 0xd8, 1, 2, 3, 0xff, 0xd9]);
    const timer = setInterval(() => {
      res.write(
        Buffer.concat([
          Buffer.from('--frame\r\nContent-Type: image/jpeg\r\n\r\n'),
          jpeg,
          Buffer.from('\r\n\r\n'),
        ]),
      );
    }, 20);
    res.on('close', () => {
      clearInterval(timer);
      state.closed++;
    });
  });
  return { server, state };
}

const listen = (s: http.Server) =>
  new Promise<number>((r) => s.listen(0, '127.0.0.1', () => r((s.address() as AddressInfo).port)));

const waitFor = async (cond: () => boolean, ms = 2000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 10));
  }
};

/** Opens a streaming request and resolves once the first bytes arrive. */
function openStream(port: number, path: string, token: string) {
  return new Promise<{ status: number; req: http.ClientRequest; res: http.IncomingMessage }>(
    (resolve, reject) => {
      const req = http.get(
        { host: '127.0.0.1', port, path, headers: { 'x-token': token } },
        (res) => {
          if (res.statusCode !== 200) {
            res.resume();
            return resolve({ status: res.statusCode ?? 0, req, res });
          }
          res.once('data', () => resolve({ status: 200, req, res }));
        },
      );
      req.on('error', reject);
    },
  );
}

describe('annotated MJPEG proxy', () => {
  let app: FastifyInstance;
  let frigate: ReturnType<typeof fakeFrigate>;
  let port: number;

  beforeEach(async () => {
    frigate = fakeFrigate();
    const frigatePort = await listen(frigate.server);
    app = Fastify();
    // token "screenA" may only see camera 1 (its rules); "admin" sees all
    registerAnnotatedProxy(app, {
      frigateUrl: `http://127.0.0.1:${frigatePort}`,
      maxPerCamera: 2,
      authorize: (req, cameraId) => {
        const tok = req.headers['x-token'];
        return tok === 'admin' || (tok === 'screenA' && cameraId === 1);
      },
      resolveCamera: (id) =>
        id === 1 || id === 2 ? { key: `cam${id}`, fps: 5, height: 480 } : null,
    });
    await app.listen({ port: 0, host: '127.0.0.1' });
    port = (app.server.address() as AddressInfo).port;
  });

  afterEach(async () => {
    await app.close();
    frigate.server.closeAllConnections();
    await new Promise((r) => frigate.server.close(r));
  });

  it('rechaza un token de pantalla que no tiene esa cámara en sus reglas', async () => {
    const r = await openStream(port, '/live-annotated/2', 'screenA');
    expect(r.status).toBe(403);
    const none = await openStream(port, '/live-annotated/1', '');
    expect(none.status).toBe(403);
    expect(frigate.state.open).toBe(0); // never reached Frigate
  });

  it('transmite el MJPEG con los parámetros verificados y cierra el upstream al desconectar el cliente', async () => {
    const r = await openStream(port, '/live-annotated/1?h=360', 'screenA');
    expect(r.status).toBe(200);
    expect(r.res.headers['content-type']).toContain('multipart/x-mixed-replace');
    expect(frigate.state.lastUrl).toBe(
      '/api/cam1?fps=5&height=360&bbox=1&timestamp=0&zones=0&mask=0&motion=0&regions=0',
    );
    expect(frigate.state.open).toBe(1);
    r.req.destroy(); // TV turns off / player hides the camera
    await waitFor(() => frigate.state.closed === 1);
  });

  it('limita las conexiones simultáneas por cámara y libera el cupo al cerrar', async () => {
    const a = await openStream(port, '/live-annotated/1', 'admin');
    const b = await openStream(port, '/live-annotated/1', 'admin');
    const c = await openStream(port, '/live-annotated/1', 'admin');
    expect([a.status, b.status, c.status]).toEqual([200, 200, 503]);
    a.req.destroy();
    await waitFor(() => frigate.state.closed === 1);
    const d = await openStream(port, '/live-annotated/1', 'admin');
    expect(d.status).toBe(200);
    b.req.destroy();
    d.req.destroy();
    await waitFor(() => frigate.state.closed === 3);
  });

  it('con maxPerCamera = 0 rechaza todo con 503 sin tocar Frigate (prueba de fallback)', async () => {
    const zero = Fastify();
    registerAnnotatedProxy(zero, {
      frigateUrl: 'http://127.0.0.1:1',
      maxPerCamera: 0,
      authorize: () => true,
      resolveCamera: () => ({ key: 'cam1', fps: 5, height: 480 }),
    });
    const res = await zero.inject({ method: 'GET', url: '/live-annotated/1' });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: 'too_many_streams' });
    await zero.close();
  });

  it('propaga 404 si Frigate no conoce la cámara', async () => {
    const r = await openStream(port, '/live-annotated/2', 'admin');
    expect(r.status).toBe(404);
  });

  it('acota fps y altura (Frigate no valida: fps=0 divide por cero)', () => {
    expect(frigateMjpegUrl('http://f:5000', 'cam1', 0, 99999)).toBe(
      'http://f:5000/api/cam1?fps=1&height=1080&bbox=1&timestamp=0&zones=0&mask=0&motion=0&regions=0',
    );
  });
});
