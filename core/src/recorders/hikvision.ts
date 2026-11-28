import { authFetch } from '../lib/digest.js';
import {
  RTSP_TEMPLATES,
  classifyFetchError,
  httpBase,
  type DiscoveredChannel,
  type RecorderConn,
  type RecorderDriver,
} from './types.js';

const tag = (xml: string, name: string) =>
  new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml)?.[1]?.trim();

/** Parses ISAPI channel lists (<VideoInputChannel> or <InputProxyChannel>). */
export function parseIsapiChannels(xml: string, element: string): DiscoveredChannel[] {
  const out: DiscoveredChannel[] = [];
  const re = new RegExp(`<${element}[^>]*>([\\s\\S]*?)</${element}>`, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) {
    const id = Number(tag(m[1], 'id'));
    if (!Number.isFinite(id) || id <= 0) continue;
    out.push({ channel: id, name: tag(m[1], 'name') || `Canal ${id}` });
  }
  return out;
}

async function get(rec: RecorderConn, path: string) {
  return authFetch(httpBase(rec) + path, {
    username: rec.username,
    password: rec.password,
    timeoutMs: 8000,
  });
}

export const hikvisionDriver: RecorderDriver = {
  brand: 'hikvision',
  supportsDiscovery: true,
  defaultRtspTemplate: RTSP_TEMPLATES.hikvision,

  async testConnection(rec) {
    try {
      const res = await get(rec, '/ISAPI/System/deviceInfo');
      if (res.status === 401) return { ok: false, error: 'auth_failed' };
      if (!res.ok)
        return { ok: false, error: 'unexpected_response', message: `HTTP ${res.status}` };
      const xml = await res.text();
      let channelCount: number | undefined;
      try {
        channelCount = (await this.discoverChannels(rec)).length || undefined;
      } catch {
        /* ignore */
      }
      return { ok: true, model: tag(xml, 'model'), channelCount };
    } catch (e) {
      return classifyFetchError(e);
    }
  },

  async discoverChannels(rec) {
    const analog = await get(rec, '/ISAPI/System/Video/inputs/channels');
    if (analog.status === 401) throw new Error('auth_failed');
    const list = analog.ok ? parseIsapiChannels(await analog.text(), 'VideoInputChannel') : [];
    // NVRs expose IP cameras through InputProxy; they follow the analog channels.
    const proxy = await get(rec, '/ISAPI/ContentMgmt/InputProxy/channels').catch(() => null);
    if (proxy?.ok) {
      // Channel numbering of hybrid devices varies by model; the user can adjust it per camera.
      const known = new Set(list.map((c) => c.channel));
      for (const c of parseIsapiChannels(await proxy.text(), 'InputProxyChannel')) {
        if (!known.has(c.channel)) list.push(c);
      }
    }
    return list;
  },
};
