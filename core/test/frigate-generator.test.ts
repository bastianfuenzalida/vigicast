import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  FrigateConfigError,
  generateFrigateConfig,
  type FrigateGenInput,
} from '../src/frigate/generator.js';

const base = (over: Partial<FrigateGenInput> = {}): FrigateGenInput => ({
  mqtt: { host: 'mosquitto', port: 1883, topicPrefix: 'frigate', withCredentials: true },
  detector: { type: 'cpu', hwaccel: 'none', cpuThreads: 3 },
  snapshotsRetainDays: 7,
  configVersion: '0.17-0',
  cameras: [
    {
      id: 2,
      name: 'Caja',
      detectUrl: 'rtsp://admin:s3cr%3Et@192.168.1.108:554/cam/realmonitor?channel=2&subtype=1',
      viewUrl: 'rtsp://admin:s3cr%3Et@192.168.1.108:554/cam/realmonitor?channel=2&subtype=1',
      viewTranscode: true,
      detect: { width: 704, height: 480, fps: 5 },
      zones: [],
      masks: [],
    },
    {
      id: 1,
      name: 'Entrada',
      detectUrl: 'rtsp://admin:pw@192.168.1.108:554/cam/realmonitor?channel=1&subtype=1',
      viewUrl: 'rtsp://admin:pw@192.168.1.108:554/cam/realmonitor?channel=1&subtype=0',
      viewTranscode: false,
      detect: { width: 640, height: 360, fps: 5 },
      zones: [
        {
          id: 7,
          points: [
            [0.1, 0.2],
            [0.5123456, 0.2],
            [0.5, 0.9],
          ],
          objects: ['person', 'dog'],
          minScore: 0.65,
          inertia: 3,
          enabled: true,
        },
        {
          id: 8,
          points: [
            [0, 0],
            [1, 0],
            [1, 1],
          ],
          objects: ['person'],
          minScore: 0.4,
          inertia: 5,
          enabled: false,
        },
        {
          id: 9,
          points: [
            [0, 0],
            [1, 1],
          ],
          objects: ['person'],
          minScore: 0.5,
          inertia: 3,
          enabled: true,
        },
      ],
      masks: [
        {
          points: [
            [0, 0],
            [0.3, 0],
            [0.3, 0.1],
            [0, 0.1],
          ],
        },
      ],
    },
  ],
  ...over,
});

describe('generateFrigateConfig', () => {
  it('matches snapshot (cpu detector, zones, masks, transcode)', () => {
    expect(generateFrigateConfig(base())).toMatchSnapshot();
  });

  it('matches snapshot with OpenVINO GPU + VAAPI', () => {
    expect(
      generateFrigateConfig(
        base({ detector: { type: 'openvino_gpu', hwaccel: 'vaapi', cpuThreads: 3 } }),
      ),
    ).toMatchSnapshot();
  });

  it('matches snapshot with no cameras (placeholder)', () => {
    expect(
      generateFrigateConfig(
        base({ cameras: [], detector: { type: 'coral_usb', hwaccel: 'none', cpuThreads: 2 } }),
      ),
    ).toMatchSnapshot();
  });

  it('produces valid YAML with the expected structure', () => {
    const cfg = parse(generateFrigateConfig(base()));
    expect(Object.keys(cfg.cameras)).toEqual(['cam1', 'cam2']);
    expect(cfg.record.enabled).toBe(false);
    expect(cfg.go2rtc.streams.cam2_view).toEqual([
      expect.stringContaining('channel=2'),
      'ffmpeg:cam2_view#video=h264',
    ]);
    expect(cfg.cameras.cam1.ffmpeg.inputs[0].path).toBe('rtsp://127.0.0.1:8554/cam1_det');
    // disabled zone and zone with < 3 points are skipped
    expect(Object.keys(cfg.cameras.cam1.zones)).toEqual(['zone7']);
    expect(cfg.cameras.cam1.zones.zone7.coordinates).toBe('0.1,0.2,0.512,0.2,0.5,0.9');
    expect(cfg.cameras.cam1.objects.track).toEqual(['dog', 'person']);
    expect(cfg.cameras.cam1.detect).toEqual({ enabled: true, width: 640, height: 360, fps: 5 });
    expect(cfg.cameras.cam2.detect).toEqual({ enabled: true, width: 704, height: 480, fps: 5 });
    expect(cfg.mqtt.user).toBe('{FRIGATE_MQTT_USER}');
  });

  it('is deterministic regardless of input order', () => {
    const a = base();
    const b = base({ cameras: [...a.cameras].reverse() });
    expect(generateFrigateConfig(a)).toBe(generateFrigateConfig(b));
  });
});

describe('generateFrigateConfig — validation', () => {
  it('fails with a clear error when a camera has no detect width/height', () => {
    const input = base();
    input.cameras[0].detect = { width: null, height: null, fps: 5 };
    expect(() => generateFrigateConfig(input)).toThrow(FrigateConfigError);
    try {
      generateFrigateConfig(input);
    } catch (e) {
      expect((e as FrigateConfigError).code).toBe('detect_size_missing');
      expect((e as FrigateConfigError).cameras).toEqual([{ id: 2, name: 'Caja' }]);
      expect((e as Error).message).toContain('Caja (cam2)');
    }
  });
});
