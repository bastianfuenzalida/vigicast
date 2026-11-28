import type { RecorderBrand, StreamKind } from '../db/schema.js';

/** Decrypted recorder data passed to drivers (never sent to the frontend). */
export interface RecorderConn {
  brand: RecorderBrand;
  host: string;
  rtspPort: number;
  httpPort: number;
  useHttps: boolean;
  username: string;
  password: string;
  rtspTemplate?: string | null;
}

export interface DiscoveredChannel {
  channel: number;
  name: string;
}

export interface ConnectionTestResult {
  ok: boolean;
  error?: 'auth_failed' | 'unreachable' | 'timeout' | 'unexpected_response' | string;
  message?: string;
  model?: string;
  channelCount?: number;
}

export interface RecorderDriver {
  readonly brand: RecorderBrand;
  readonly supportsDiscovery: boolean;
  /** Default RTSP template; see buildRtspUrl for placeholders. */
  readonly defaultRtspTemplate: string | null;
  testConnection(rec: RecorderConn): Promise<ConnectionTestResult>;
  discoverChannels(rec: RecorderConn): Promise<DiscoveredChannel[]>;
}

export const RTSP_TEMPLATES: Record<RecorderBrand, string | null> = {
  dahua: 'rtsp://{user}:{pass}@{ip}:{port}/cam/realmonitor?channel={ch}&subtype={subtype}',
  hikvision: 'rtsp://{user}:{pass}@{ip}:{port}/Streaming/Channels/{ch}0{streamNo}',
  generic: null,
};

/**
 * Placeholders: {user} {pass} {ip} {port} {ch} {subtype} (0 main / 1 sub)
 * {streamNo} (1 main / 2 sub) {stream} (main / sub). Credentials are URL-encoded.
 */
export function buildRtspUrl(
  template: string,
  rec: RecorderConn,
  channel: number,
  stream: StreamKind,
): string {
  const vars: Record<string, string> = {
    user: encodeURIComponent(rec.username),
    pass: encodeURIComponent(rec.password),
    ip: rec.host,
    port: String(rec.rtspPort),
    ch: String(channel),
    subtype: stream === 'main' ? '0' : '1',
    streamNo: stream === 'main' ? '1' : '2',
    stream,
  };
  let url = template.replace(/\{(\w+)\}/g, (m, k: string) => vars[k] ?? m);
  // No credentials configured → drop the empty "user:pass@" part.
  if (!rec.username && !rec.password) url = url.replace(/^(rtsps?:\/\/):@/, '$1');
  return url;
}

export function httpBase(rec: RecorderConn): string {
  const proto = rec.useHttps ? 'https' : 'http';
  const defPort = rec.useHttps ? 443 : 80;
  return `${proto}://${rec.host}${rec.httpPort === defPort ? '' : `:${rec.httpPort}`}`;
}

export function classifyFetchError(e: unknown): ConnectionTestResult {
  const err = e as Error & { cause?: { code?: string } };
  if (err.name === 'TimeoutError' || err.name === 'AbortError')
    return { ok: false, error: 'timeout' };
  return { ok: false, error: 'unreachable', message: err.cause?.code ?? err.message };
}
