import { stringify } from 'yaml';
import { defaultObjectScore, type Point } from '../db/schema.js';
import type { DetectorType } from '../settings/service.js';

export const cameraKey = (id: number) => `cam${id}`;
export const zoneKey = (id: number) => `zone${id}`;
export const detStreamKey = (id: number) => `cam${id}_det`;
export const viewStreamKey = (id: number) => `cam${id}_view`;

export interface FrigateZoneInput {
  id: number;
  points: Point[];
  objects: string[];
  minScore: number;
  inertia: number;
  enabled: boolean;
}

export interface FrigateCameraInput {
  id: number;
  name: string;
  detectUrl: string;
  viewUrl: string;
  viewTranscode: boolean;
  detect: { width?: number | null; height?: number | null; fps: number };
  zones: FrigateZoneInput[];
  masks: { points: Point[] }[];
  /** Labels detected and drawn (annotated view). Zone objects are added on top. */
  trackObjects?: string[];
  /** FPS requested for the annotated MJPEG view. */
  annotatedFps?: number;
  /** True when at least one ENABLED rule shows this camera with viewMode "annotated". */
  annotatedInUse?: boolean;
  /** Per-label minimum confidence; missing labels use defaultObjectScore(). */
  objectScores?: Record<string, number>;
  /**
   * What enabled rules need from this camera (computed by the manager):
   * - inUse false → no snapshots for this camera;
   * - zoneIds: zones that trigger rules; null = a rule triggers on any detection of the camera;
   * - labels: labels that trigger.
   * Undefined = no restriction (snapshots for every object).
   */
  snapshotTriggers?: { inUse: boolean; zoneIds: number[] | null; labels: string[] };
}

/**
 * Per-camera snapshots: only what rules use. Frigate 0.17.2 SnapshotsConfig has required_zones
 * but no label filter, so labels that never trigger get retain.objects.<label> = 0 → Frigate
 * still writes them but its cleanup (every 5 min) deletes them on the next pass.
 */
export function snapshotsBlock(
  cam: Pick<FrigateCameraInput, 'snapshotTriggers'>,
  tracked: string[],
  activeZoneIds: number[],
  retainDays: number,
): Record<string, unknown> {
  const t = cam.snapshotTriggers;
  if (!t) return { enabled: true };
  if (!t.inUse) return { enabled: false };
  const out: Record<string, unknown> = { enabled: true };
  if (t.zoneIds) {
    const zones = t.zoneIds.filter((id) => activeZoneIds.includes(id)).sort((a, b) => a - b);
    if (zones.length) out.required_zones = zones.map(zoneKey);
  }
  const drop = tracked.filter((l) => !t.labels.includes(l));
  out.retain = {
    default: retainDays,
    ...(drop.length ? { objects: Object.fromEntries(drop.map((l) => [l, 0])) } : {}),
  };
  return out;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Camera-level filters for one label:
 * - threshold = configured confidence for the label, lowered to the minScore of any active zone
 *   watching it (otherwise that zone could never fire below the camera threshold);
 * - min_score = min(threshold, 0.5): per-frame floor so tracking survives a single weak frame
 *   (Frigate's default relation 0.5 / 0.7).
 */
export function labelFilter(
  label: string,
  cam: Pick<FrigateCameraInput, 'objectScores'>,
  activeZones: Pick<FrigateZoneInput, 'objects' | 'minScore'>[],
): { min_score: number; threshold: number } {
  const configured = cam.objectScores?.[label] ?? defaultObjectScore(label);
  const zoneScores = activeZones.filter((z) => z.objects.includes(label)).map((z) => z.minScore);
  const threshold = r2(Math.min(configured, ...zoneScores));
  return { min_score: r2(Math.min(threshold, 0.5)), threshold };
}

export const MAX_DETECT_FPS = 10;

/**
 * Detection FPS actually written: the debug MJPEG cannot show more frames than Frigate
 * detects, so annotatedFps raises detect.fps (capped at MAX_DETECT_FPS, more CPU) — but only
 * when an enabled rule actually uses the annotated view with this camera.
 */
export function effectiveDetectFps(
  cam: Pick<FrigateCameraInput, 'detect' | 'annotatedFps' | 'annotatedInUse'>,
) {
  if (!cam.annotatedInUse) return cam.detect.fps;
  const wanted = Math.min(MAX_DETECT_FPS, cam.annotatedFps ?? 0);
  return Math.max(cam.detect.fps, wanted);
}

/** objects.track = trackObjects ∪ objects of the active zones (falls back to person). */
export function trackedLabels(
  cam: Pick<FrigateCameraInput, 'trackObjects'>,
  activeZones: Pick<FrigateZoneInput, 'objects'>[],
): string[] {
  const set = new Set([...(cam.trackObjects ?? []), ...activeZones.flatMap((z) => z.objects)]);
  if (set.size === 0) set.add('person');
  return [...set].sort();
}

export interface FrigateGenInput {
  mqtt: { host: string; port: number; topicPrefix: string; withCredentials: boolean };
  detector: { type: DetectorType; hwaccel: 'none' | 'vaapi' | 'qsv' | 'rpi'; cpuThreads: number };
  snapshotsRetainDays: number;
  /** Frigate config schema version (e.g. '0.16-0'). */
  configVersion: string;
  cameras: FrigateCameraInput[];
}

const round = (n: number) => Number(Math.min(1, Math.max(0, n)).toFixed(3));
export const coords = (points: Point[]) =>
  points.map(([x, y]) => `${round(x)},${round(y)}`).join(',');

function detectorsBlock(d: FrigateGenInput['detector']): {
  detectors: Record<string, unknown>;
  model?: unknown;
} {
  switch (d.type) {
    case 'openvino_cpu':
    case 'openvino_gpu':
      // Default SSDLite MobileNet v2 model bundled in the Frigate image (/openvino-model).
      // Verify on the server against the 0.17 docs: see docs/frigate.md.
      return {
        detectors: { ov: { type: 'openvino', device: d.type === 'openvino_gpu' ? 'GPU' : 'CPU' } },
        model: {
          width: 300,
          height: 300,
          input_tensor: 'nhwc',
          input_pixel_format: 'bgr',
          path: '/openvino-model/ssdlite_mobilenet_v2.xml',
          labelmap_path: '/openvino-model/coco_91cl_bkgr.txt',
        },
      };
    case 'coral_usb':
      return { detectors: { coral: { type: 'edgetpu', device: 'usb' } } };
    case 'coral_pci':
      return { detectors: { coral: { type: 'edgetpu', device: 'pci' } } };
    case 'cpu':
    default:
      return { detectors: { cpu1: { type: 'cpu', num_threads: d.cpuThreads } } };
  }
}

const HWACCEL: Record<string, string | undefined> = {
  vaapi: 'preset-vaapi',
  qsv: 'preset-intel-qsv-h264',
  rpi: 'preset-rpi-64-h264',
};

/** Thrown when the data model cannot produce a valid Frigate config. */
export class FrigateConfigError extends Error {
  constructor(
    public readonly code: 'detect_size_missing',
    public readonly cameras: { id: number; name: string }[],
  ) {
    super(
      `${code}: falta el ancho/alto del stream de detección en: ${cameras
        .map((c) => `${c.name} (cam${c.id})`)
        .join(', ')}. Usa «Probar stream» en la cámara para obtenerlo.`,
    );
  }
}

export const missingDetectSize = (cams: FrigateCameraInput[]) =>
  cams.filter((c) => !c.detect.width || !c.detect.height).map((c) => ({ id: c.id, name: c.name }));

/** Builds a deterministic Frigate config.yml from the VigiCast data model. */
export function generateFrigateConfig(input: FrigateGenInput): string {
  const missing = missingDetectSize(input.cameras);
  if (missing.length) throw new FrigateConfigError('detect_size_missing', missing);
  const { detectors, model } = detectorsBlock(input.detector);
  const streams: Record<string, string[]> = {};
  const cameras: Record<string, unknown> = {};

  const sorted = [...input.cameras].sort((a, b) => a.id - b.id);
  for (const cam of sorted) {
    streams[detStreamKey(cam.id)] = [cam.detectUrl];
    streams[viewStreamKey(cam.id)] = cam.viewTranscode
      ? [cam.viewUrl, `ffmpeg:${viewStreamKey(cam.id)}#video=h264`]
      : [cam.viewUrl];

    const activeZones = cam.zones
      .filter((z) => z.enabled && z.points.length >= 3)
      .sort((a, b) => a.id - b.id);
    const labels = trackedLabels(cam, activeZones);

    const zonesOut: Record<string, unknown> = {};
    for (const z of activeZones) {
      const objs = z.objects.length ? [...z.objects].sort() : ['person'];
      zonesOut[zoneKey(z.id)] = {
        coordinates: coords(z.points),
        inertia: z.inertia,
        objects: objs,
        filters: Object.fromEntries(objs.map((o) => [o, { threshold: z.minScore }])),
      };
    }

    const camera: Record<string, unknown> = {
      enabled: true,
      ffmpeg: {
        inputs: [
          {
            path: `rtsp://127.0.0.1:8554/${detStreamKey(cam.id)}`,
            input_args: 'preset-rtsp-restream',
            roles: ['detect'],
          },
        ],
      },
      // width/height are always written: resolution auto-detection changed in Frigate 0.17.
      detect: {
        enabled: true,
        width: cam.detect.width,
        height: cam.detect.height,
        fps: effectiveDetectFps(cam),
      },
      objects: {
        track: labels,
        filters: Object.fromEntries(labels.map((l) => [l, labelFilter(l, cam, activeZones)])),
      },
    };
    const masks = cam.masks.filter((m) => m.points.length >= 3).map((m) => coords(m.points));
    if (masks.length) camera.motion = { mask: masks };
    if (Object.keys(zonesOut).length) camera.zones = zonesOut;
    camera.snapshots = snapshotsBlock(
      cam,
      labels,
      activeZones.map((z) => z.id),
      input.snapshotsRetainDays,
    );
    cameras[cameraKey(cam.id)] = camera;
  }

  // Frigate refuses to start without cameras: keep a disabled placeholder.
  if (sorted.length === 0) {
    cameras.vigicast_placeholder = {
      enabled: false,
      ffmpeg: { inputs: [{ path: 'rtsp://127.0.0.1:8554/placeholder', roles: ['detect'] }] },
    };
  }

  const config: Record<string, unknown> = {
    mqtt: {
      enabled: true,
      host: input.mqtt.host,
      port: input.mqtt.port,
      topic_prefix: input.mqtt.topicPrefix,
      client_id: 'frigate',
      ...(input.mqtt.withCredentials
        ? { user: '{FRIGATE_MQTT_USER}', password: '{FRIGATE_MQTT_PASSWORD}' }
        : {}),
    },
    detectors,
    ...(model ? { model } : {}),
    ...(HWACCEL[input.detector.hwaccel]
      ? { ffmpeg: { hwaccel_args: HWACCEL[input.detector.hwaccel] } }
      : {}),
    record: { enabled: false },
    // Global defaults; each camera enables them only if a rule uses it (see snapshotsBlock).
    snapshots: {
      enabled: false,
      bounding_box: true,
      retain: { default: input.snapshotsRetainDays },
    },
    birdseye: { enabled: false },
    // go2rtc API on all interfaces of the container (still NOT published by docker): core reaches
    // it at frigate:1984 for MSE and snapshots; Frigate's nginx keeps using 127.0.0.1:1984.
    go2rtc: { api: { listen: ':1984' }, streams },
    cameras,
    // Tells Frigate the config schema is current, so it does not run its in-place migrations.
    version: input.configVersion,
  };

  return (
    '# Generado por VigiCast — NO editar a mano: los cambios se sobrescriben al aplicar.\n' +
    stringify(config, { lineWidth: 0, sortMapEntries: false })
  );
}
