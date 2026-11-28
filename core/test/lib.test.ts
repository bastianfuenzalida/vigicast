import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { maskUrl, parseKey, SecretBox } from '../src/lib/crypto.js';
import { buildDigestHeader, parseAuthHeader } from '../src/lib/digest.js';
import { isWithinSchedule, zonedParts } from '../src/lib/schedule.js';
import { parseChannelTitles } from '../src/recorders/dahua.js';
import { parseIsapiChannels } from '../src/recorders/hikvision.js';
import { buildRtspUrl, RTSP_TEMPLATES, type RecorderConn } from '../src/recorders/types.js';
import { FrigateMqttSource } from '../src/triggers/frigate-mqtt.js';
import type { TriggerEvent } from '../src/triggers/types.js';
import { pino } from 'pino';

describe('SecretBox (AES-256-GCM)', () => {
  const box = new SecretBox(randomBytes(32));
  it('round-trips and uses a random IV', () => {
    const a = box.encrypt('clave-123');
    expect(box.decrypt(a)).toBe('clave-123');
    expect(box.encrypt('clave-123')).not.toBe(a);
  });
  it('rejects tampered payloads and foreign keys', () => {
    const a = box.encrypt('x');
    const parts = a.split('.');
    parts[3] = Buffer.from('y').toString('base64url');
    expect(() => box.decrypt(parts.join('.'))).toThrow();
    expect(() => new SecretBox(randomBytes(32)).decrypt(a)).toThrow();
  });
  it('parses hex and base64 keys', () => {
    const k = randomBytes(32);
    expect(parseKey(k.toString('hex')).equals(k)).toBe(true);
    expect(parseKey(k.toString('base64')).equals(k)).toBe(true);
    expect(() => parseKey('short')).toThrow();
  });
  it('masks credentials in URLs', () => {
    expect(maskUrl('rtsp://admin:pa%40ss@10.0.0.2:554/x')).toBe('rtsp://admin:****@10.0.0.2:554/x');
    expect(maskUrl('rtsp://10.0.0.2/x')).toBe('rtsp://10.0.0.2/x');
  });
});

describe('RTSP templates', () => {
  const rec: RecorderConn = {
    brand: 'dahua',
    host: '192.168.1.108',
    rtspPort: 554,
    httpPort: 80,
    useHttps: false,
    username: 'admin',
    password: 'p@ss:w/rd',
  };
  it('dahua', () => {
    expect(buildRtspUrl(RTSP_TEMPLATES.dahua!, rec, 3, 'sub')).toBe(
      'rtsp://admin:p%40ss%3Aw%2Frd@192.168.1.108:554/cam/realmonitor?channel=3&subtype=1',
    );
    expect(buildRtspUrl(RTSP_TEMPLATES.dahua!, rec, 3, 'main')).toContain('subtype=0');
  });
  it('hikvision', () => {
    expect(buildRtspUrl(RTSP_TEMPLATES.hikvision!, rec, 2, 'main')).toBe(
      'rtsp://admin:p%40ss%3Aw%2Frd@192.168.1.108:554/Streaming/Channels/201',
    );
    expect(buildRtspUrl(RTSP_TEMPLATES.hikvision!, rec, 2, 'sub')).toMatch(/\/202$/);
  });
  it('drops empty credentials', () => {
    expect(
      buildRtspUrl(RTSP_TEMPLATES.dahua!, { ...rec, username: '', password: '' }, 1, 'sub'),
    ).toBe('rtsp://192.168.1.108:554/cam/realmonitor?channel=1&subtype=1');
  });
});

describe('Recorder discovery parsers', () => {
  it('dahua ChannelTitle', () => {
    const txt =
      'table.ChannelTitle[0].Name=Entrada\r\ntable.ChannelTitle[1].Name=Caja\r\ntable.ChannelTitle[2].Name=\r\n';
    expect(parseChannelTitles(txt)).toEqual([
      { channel: 1, name: 'Entrada' },
      { channel: 2, name: 'Caja' },
      { channel: 3, name: 'Canal 3' },
    ]);
  });
  it('hikvision ISAPI', () => {
    const xml = `<VideoInputChannelList><VideoInputChannel><id>1</id><name>Bodega</name></VideoInputChannel>
      <VideoInputChannel version="2.0"><id>2</id><name></name></VideoInputChannel></VideoInputChannelList>`;
    expect(parseIsapiChannels(xml, 'VideoInputChannel')).toEqual([
      { channel: 1, name: 'Bodega' },
      { channel: 2, name: 'Canal 2' },
    ]);
  });
});

describe('Digest auth', () => {
  it('computes the RFC 2617 example response', () => {
    const { params } = parseAuthHeader(
      'Digest realm="testrealm@host.com", qop="auth,auth-int", nonce="dcd98b7102dd2f0e8b11d0f600bfb0c093", opaque="5ccc069c403ebaf9f0171e9517f40e41"',
    );
    const h = buildDigestHeader(params, {
      username: 'Mufasa',
      password: 'Circle Of Life',
      method: 'GET',
      uri: '/dir/index.html',
      cnonce: '0a4f113b',
      nc: '00000001',
    });
    expect(h).toContain('response="6629fae49393a05397450978507c4ef1"');
    expect(h).toContain('qop=auth');
    expect(h).toContain('opaque="5ccc069c403ebaf9f0171e9517f40e41"');
  });
});

describe('Schedules', () => {
  // 2026-11-27 is a Friday. America/Santiago is UTC-3 in November (DST).
  const at = (iso: string) => new Date(iso);
  it('resolves local weekday/time in the configured time zone', () => {
    expect(zonedParts(at('2026-11-27T12:30:00Z'), 'America/Santiago')).toEqual({
      weekday: 5,
      minutes: 9 * 60 + 30,
    });
  });
  it('evaluates normal and overnight windows', () => {
    const tz = 'America/Santiago';
    const weekend = [{ days: [6, 0], from: '10:00', to: '20:00' }];
    expect(isWithinSchedule(weekend, at('2026-11-28T14:00:00Z'), tz)).toBe(true); // Sat 11:00
    expect(isWithinSchedule(weekend, at('2026-11-27T14:00:00Z'), tz)).toBe(false); // Fri
    const night = [{ days: [5], from: '22:00', to: '06:00' }];
    expect(isWithinSchedule(night, at('2026-11-28T02:00:00Z'), tz)).toBe(true); // Fri 23:00
    expect(isWithinSchedule(night, at('2026-11-28T07:00:00Z'), tz)).toBe(true); // Sat 04:00 (from Fri)
    expect(isWithinSchedule(night, at('2026-11-28T10:00:00Z'), tz)).toBe(false); // Sat 07:00
    expect(isWithinSchedule(null, at('2026-11-28T10:00:00Z'), tz)).toBe(true);
  });
});

describe('FrigateMqttSource', () => {
  it('emits on 0 → n → 0 transitions of watched labels only', () => {
    const src = new FrigateMqttSource(
      {
        url: 'mqtt://x',
        topicPrefix: 'frigate',
        resolve: (n) =>
          n === 'zone5' ? { cameraId: 1, zoneId: 5, labels: ['person', 'dog'] } : undefined,
      },
      pino({ level: 'silent' }),
    );
    const events: TriggerEvent[] = [];
    src.onEvent((e) => events.push(e));
    src.handleMessage('frigate/zone5/person', '1');
    src.handleMessage('frigate/zone5/person', '2');
    src.handleMessage('frigate/zone5/dog', '1');
    src.handleMessage('frigate/zone5/car', '3');
    src.handleMessage('frigate/zone5/person', '0');
    src.handleMessage('frigate/zone5/dog', '0');
    src.handleMessage('frigate/unknown/person', '1');
    src.handleMessage('frigate/zone5/person/active', '1');
    expect(events.map((e) => [e.cameraId, e.zoneId, e.active])).toEqual([
      [1, 5, true],
      [1, 5, false],
    ]);
    // only the manual trigger may emit wildcard events
    expect(events.every((e) => e.anyZone === false)).toBe(true);
    src.handleMessage('frigate/zone5/person', '1');
    src.handleMessage('frigate/available', 'offline');
    expect(events.at(-1)?.active).toBe(false);
  });
});
