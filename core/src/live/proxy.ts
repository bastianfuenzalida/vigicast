import type { FastifyInstance, FastifyRequest } from 'fastify';
import WebSocket from 'ws';
import type { AppContext } from '../context.js';
import { PlayerHub } from '../players/hub.js';
import { viewStreamKey } from '../frigate/generator.js';

/**
 * Authenticated WebSocket proxy to go2rtc (/api/ws — MSE / WebRTC signalling).
 * Players authenticate with their token (query or cookie) and may only open cameras assigned
 * to them through rules; panel users authenticate with their session.
 * go2rtc itself is never exposed outside the docker network.
 */
/**
 * Shared by /live and /live-annotated: panel users (any role) may open any camera; a player
 * only the cameras of the rules targeting its screen (or a camera it was told to show).
 */
export function canViewCamera(ctx: AppContext, req: FastifyRequest, cameraId: number): boolean {
  if (req.user) return true;
  const screenId = ctx.players.screenIdForToken(PlayerHub.tokenFromRequest(req));
  return screenId !== null && ctx.players.canScreenView(screenId, cameraId);
}

export function registerLiveProxy(app: FastifyInstance, ctx: AppContext) {
  const wsBase = ctx.env.GO2RTC_URL.replace(/^http/, 'ws');

  app.get<{ Params: { cameraId: string } }>(
    '/live/:cameraId',
    { websocket: true },
    (client, req) => {
      const cameraId = Number(req.params.cameraId);
      if (!Number.isInteger(cameraId) || !canViewCamera(ctx, req, cameraId)) {
        client.close(4401, 'unauthorized');
        return;
      }

      const upstream = new WebSocket(
        `${wsBase}/api/ws?src=${encodeURIComponent(viewStreamKey(cameraId))}`,
        {
          handshakeTimeout: 8000,
        },
      );
      const queue: { data: WebSocket.RawData; binary: boolean }[] = [];

      upstream.on('open', () => {
        for (const m of queue) upstream.send(m.data, { binary: m.binary });
        queue.length = 0;
      });
      upstream.on('message', (data, isBinary) => {
        if (client.readyState === client.OPEN) client.send(data, { binary: isBinary });
      });
      upstream.on('close', () => client.close(1000, 'upstream_closed'));
      upstream.on('error', (err) => {
        req.log.warn({ cameraId, err: err.message }, 'go2rtc upstream error');
        client.close(1011, 'upstream_error');
      });

      client.on('message', (data, isBinary) => {
        if (upstream.readyState === WebSocket.OPEN) upstream.send(data, { binary: isBinary });
        else if (queue.length < 20) queue.push({ data, binary: isBinary });
      });
      client.on('close', () => upstream.terminate());
      client.on('error', () => upstream.terminate());
    },
  );
}
