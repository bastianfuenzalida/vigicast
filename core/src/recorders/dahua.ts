import { authFetch } from '../lib/digest.js';
import {
  RTSP_TEMPLATES,
  classifyFetchError,
  httpBase,
  type ConnectionTestResult,
  type DiscoveredChannel,
  type RecorderConn,
  type RecorderDriver,
} from './types.js';

/** Parses Dahua "key=value" CGI responses. */
export function parseKeyValue(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const i = line.indexOf('=');
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

/** table.ChannelTitle[0].Name=Entrada → [{ channel: 1, name: 'Entrada' }] */
export function parseChannelTitles(text: string): DiscoveredChannel[] {
  const out: DiscoveredChannel[] = [];
  const re = /table\.ChannelTitle\[(\d+)\]\.Name=(.*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)))
    out.push({ channel: Number(m[1]) + 1, name: m[2].trim() || `Canal ${Number(m[1]) + 1}` });
  return out.sort((a, b) => a.channel - b.channel);
}

async function get(rec: RecorderConn, path: string): Promise<Response> {
  return authFetch(httpBase(rec) + path, {
    username: rec.username,
    password: rec.password,
    timeoutMs: 8000,
  });
}

export const dahuaDriver: RecorderDriver = {
  brand: 'dahua',
  supportsDiscovery: true,
  defaultRtspTemplate: RTSP_TEMPLATES.dahua,

  async testConnection(rec): Promise<ConnectionTestResult> {
    try {
      const res = await get(rec, '/cgi-bin/magicBox.cgi?action=getDeviceType');
      if (res.status === 401) return { ok: false, error: 'auth_failed' };
      if (!res.ok)
        return { ok: false, error: 'unexpected_response', message: `HTTP ${res.status}` };
      const kv = parseKeyValue(await res.text());
      let channelCount: number | undefined;
      try {
        channelCount = (await this.discoverChannels(rec)).length || undefined;
      } catch {
        /* model info is enough to report success */
      }
      return { ok: true, model: kv.type ?? kv.deviceType, channelCount };
    } catch (e) {
      return classifyFetchError(e);
    }
  },

  async discoverChannels(rec) {
    const res = await get(rec, '/cgi-bin/configManager.cgi?action=getConfig&name=ChannelTitle');
    if (res.status === 401) throw new Error('auth_failed');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return parseChannelTitles(await res.text());
  },
};
