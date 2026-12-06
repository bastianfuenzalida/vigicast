import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  FrigateConfigError,
  effectiveDetectFps,
  trackedLabels,
  labelFilter,
  snapshotsBlock,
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

describe('generateFrigateConfig — vista con detección', () => {
  it('objects.track = trackObjects ∪ objetos de las zonas (zonas siguen definiendo el disparo)', () => {
    const input = base();
    input.cameras[0].trackObjects = ['car', 'person', 'bird']; // cam2, no zones
    input.cameras[1].trackObjects = ['truck']; // cam1, zone7 = person+dog
    const cfg = parse(generateFrigateConfig(input));
    expect(cfg.cameras.cam2.objects.track).toEqual(['bird', 'car', 'person']);
    expect(cfg.cameras.cam1.objects.track).toEqual(['dog', 'person', 'truck']);
    // zone objects (what triggers) are untouched by trackObjects
    expect(cfg.cameras.cam1.zones.zone7.objects).toEqual(['dog', 'person']);
    expect(Object.keys(cfg.cameras.cam1.objects.filters)).toEqual(['dog', 'person', 'truck']);
  });

  it('sin trackObjects ni zonas, detecta persona', () => {
    expect(trackedLabels({ trackObjects: [] }, [])).toEqual(['person']);
  });

  it('annotatedFps > detect.fps sube detect.fps (máx. 10) si una regla habilitada usa la vista', () => {
    const input = base();
    input.cameras[0].annotatedFps = 8; // detect 5 → 8
    input.cameras[0].annotatedInUse = true;
    input.cameras[1].annotatedFps = 15; // detect 5 → capped 10
    input.cameras[1].annotatedInUse = true;
    const cfg = parse(generateFrigateConfig(input));
    expect(cfg.cameras.cam2.detect.fps).toBe(8);
    expect(cfg.cameras.cam1.detect.fps).toBe(10);
    // never lowers
    expect(effectiveDetectFps({ detect: { fps: 7 }, annotatedFps: 3, annotatedInUse: true })).toBe(
      7,
    );
  });

  it('sin regla habilitada en modo "annotated" no toca detect.fps', () => {
    const input = base();
    input.cameras[0].annotatedFps = 10;
    input.cameras[0].annotatedInUse = false;
    input.cameras[1].annotatedFps = 10; // annotatedInUse undefined
    const cfg = parse(generateFrigateConfig(input));
    expect(cfg.cameras.cam2.detect.fps).toBe(5);
    expect(cfg.cameras.cam1.detect.fps).toBe(5);
  });

  it('matches snapshot with trackObjects and annotated fps (in use)', () => {
    const input = base();
    input.cameras[0].trackObjects = ['person', 'car'];
    input.cameras[0].annotatedFps = 8;
    input.cameras[0].annotatedInUse = true;
    expect(generateFrigateConfig(input)).toMatchSnapshot();
  });

  it('matches snapshot with trackObjects and annotated fps (not in use)', () => {
    const input = base();
    input.cameras[0].trackObjects = ['person', 'car'];
    input.cameras[0].annotatedFps = 8;
    expect(generateFrigateConfig(input)).toMatchSnapshot();
  });
});

describe('generateFrigateConfig — confianza por objeto', () => {
  it('defaults: persona 0.6, vehículos 0.7, animales 0.6 (min_score = min(threshold, 0.5))', () => {
    expect(labelFilter('person', {}, [])).toEqual({ min_score: 0.5, threshold: 0.6 });
    expect(labelFilter('truck', {}, [])).toEqual({ min_score: 0.5, threshold: 0.7 });
    expect(labelFilter('bird', {}, [])).toEqual({ min_score: 0.5, threshold: 0.6 });
  });

  it('usa el valor configurado y lo baja al minScore de una zona que vigila ese objeto', () => {
    expect(labelFilter('car', { objectScores: { car: 0.8 } }, [])).toEqual({
      min_score: 0.5,
      threshold: 0.8,
    });
    expect(labelFilter('person', { objectScores: { person: 0.4 } }, [])).toEqual({
      min_score: 0.4,
      threshold: 0.4,
    });
    const zones = [
      { objects: ['person'], minScore: 0.55 },
      { objects: ['car'], minScore: 0.3 },
    ];
    expect(labelFilter('person', { objectScores: { person: 0.75 } }, zones).threshold).toBe(0.55);
    expect(labelFilter('car', {}, zones).threshold).toBe(0.3);
  });

  it('escribe objects.filters.<label> con esos valores en el config', () => {
    const input = base();
    input.cameras[0].trackObjects = ['person', 'car', 'dog'];
    input.cameras[0].objectScores = { car: 0.85, dog: 0.65 };
    const cfg = parse(generateFrigateConfig(input));
    expect(cfg.cameras.cam2.objects.filters).toEqual({
      car: { min_score: 0.5, threshold: 0.85 },
      dog: { min_score: 0.5, threshold: 0.65 },
      person: { min_score: 0.5, threshold: 0.6 },
    });
  });

  it('go2rtc API escucha en todas las interfaces del contenedor', () => {
    const cfg = parse(generateFrigateConfig(base()));
    expect(cfg.go2rtc.api).toEqual({ listen: ':1984' });
  });
});

describe('generateFrigateConfig — snapshots solo para lo que disparan las reglas', () => {
  it('cámara sin reglas habilitadas → sin snapshots', () => {
    expect(
      snapshotsBlock(
        { snapshotTriggers: { inUse: false, zoneIds: [], labels: [] } },
        ['person'],
        [7],
        3,
      ),
    ).toEqual({ enabled: false });
  });

  it('regla por zona → required_zones y retain 0 para los labels que no disparan', () => {
    const b = snapshotsBlock(
      { snapshotTriggers: { inUse: true, zoneIds: [9, 7], labels: ['person'] } },
      ['car', 'dog', 'person'],
      [7], // zone 9 is disabled / not in the config → not required
      3,
    );
    expect(b).toEqual({
      enabled: true,
      required_zones: ['zone7'],
      retain: { default: 3, objects: { car: 0, dog: 0 } },
    });
  });

  it('regla de cámara completa → sin required_zones', () => {
    expect(
      snapshotsBlock(
        { snapshotTriggers: { inUse: true, zoneIds: null, labels: ['person'] } },
        ['person'],
        [7],
        1.5,
      ),
    ).toEqual({
      enabled: true,
      retain: { default: 1.5 },
    });
  });

  it('en el config: global desactivado, por cámara según sus reglas', () => {
    const input = base();
    input.snapshotsRetainDays = 3;
    input.cameras[0].snapshotTriggers = { inUse: false, zoneIds: [], labels: [] };
    input.cameras[1].trackObjects = ['person', 'car'];
    input.cameras[1].snapshotTriggers = { inUse: true, zoneIds: [7], labels: ['person'] };
    const cfg = parse(generateFrigateConfig(input));
    expect(cfg.snapshots).toEqual({ enabled: false, bounding_box: true, retain: { default: 3 } });
    expect(cfg.cameras.cam2.snapshots).toEqual({ enabled: false });
    expect(cfg.cameras.cam1.snapshots).toEqual({
      enabled: true,
      required_zones: ['zone7'],
      retain: { default: 3, objects: { car: 0, dog: 0 } },
    });
  });
});
