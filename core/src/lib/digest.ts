import { createHash, randomBytes } from 'node:crypto';

const md5 = (s: string) => createHash('md5').update(s).digest('hex');

export interface AuthFetchOptions {
  username: string;
  password: string;
  method?: string;
  body?: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export function parseAuthHeader(header: string): {
  scheme: string;
  params: Record<string, string>;
} {
  const idx = header.indexOf(' ');
  const scheme = (idx === -1 ? header : header.slice(0, idx)).toLowerCase();
  const params: Record<string, string> = {};
  const re = /(\w+)=("([^"]*)"|([^,\s]*))/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(header.slice(idx + 1)))) params[m[1].toLowerCase()] = m[3] ?? m[4] ?? '';
  return { scheme, params };
}

export function buildDigestHeader(
  params: Record<string, string>,
  opts: {
    username: string;
    password: string;
    method: string;
    uri: string;
    cnonce?: string;
    nc?: string;
  },
): string {
  const { realm = '', nonce = '', opaque, qop } = params;
  const algorithm = (params.algorithm ?? 'MD5').toUpperCase();
  const cnonce = opts.cnonce ?? randomBytes(8).toString('hex');
  const nc = opts.nc ?? '00000001';
  let ha1 = md5(`${opts.username}:${realm}:${opts.password}`);
  if (algorithm === 'MD5-SESS') ha1 = md5(`${ha1}:${nonce}:${cnonce}`);
  const ha2 = md5(`${opts.method}:${opts.uri}`);
  const qopValue = qop
    ?.split(',')
    .map((q) => q.trim())
    .find((q) => q === 'auth');
  const response = qopValue
    ? md5(`${ha1}:${nonce}:${nc}:${cnonce}:${qopValue}:${ha2}`)
    : md5(`${ha1}:${nonce}:${ha2}`);
  const parts = [
    `username="${opts.username}"`,
    `realm="${realm}"`,
    `nonce="${nonce}"`,
    `uri="${opts.uri}"`,
    `algorithm=${algorithm === 'MD5-SESS' ? 'MD5-sess' : 'MD5'}`,
    `response="${response}"`,
  ];
  if (qopValue) parts.push(`qop=${qopValue}`, `nc=${nc}`, `cnonce="${cnonce}"`);
  if (opaque !== undefined) parts.push(`opaque="${opaque}"`);
  return `Digest ${parts.join(', ')}`;
}

/** fetch() with transparent HTTP Digest (or Basic) authentication. */
export async function authFetch(url: string, opts: AuthFetchOptions): Promise<Response> {
  const method = opts.method ?? 'GET';
  const signal = opts.signal ?? AbortSignal.timeout(opts.timeoutMs ?? 8000);
  const first = await fetch(url, { method, body: opts.body, headers: opts.headers, signal });
  if (first.status !== 401) return first;
  const www = first.headers.get('www-authenticate') ?? '';
  await first.arrayBuffer().catch(() => undefined);
  const { scheme, params } = parseAuthHeader(www);
  const u = new URL(url);
  let authorization: string;
  if (scheme === 'digest') {
    authorization = buildDigestHeader(params, {
      username: opts.username,
      password: opts.password,
      method,
      uri: u.pathname + u.search,
    });
  } else {
    authorization = 'Basic ' + Buffer.from(`${opts.username}:${opts.password}`).toString('base64');
  }
  return fetch(url, {
    method,
    body: opts.body,
    headers: { ...opts.headers, Authorization: authorization },
    signal,
  });
}
