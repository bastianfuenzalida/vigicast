import { z } from 'zod';
import path from 'node:path';

const emptyToUndef = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);
function str(): z.ZodType<string | undefined, z.ZodTypeDef, unknown>;
function str(def: string): z.ZodType<string, z.ZodTypeDef, unknown>;
function str(def?: string): z.ZodType<string | undefined, z.ZodTypeDef, unknown> {
  return def === undefined
    ? z.preprocess(emptyToUndef, z.string().optional())
    : z.preprocess(emptyToUndef, z.string().default(def));
}

const schema = z.object({
  NODE_ENV: str('production'),
  HOST: str('0.0.0.0'),
  PORT: z.preprocess(emptyToUndef, z.coerce.number().int().default(3000)),
  LOG_LEVEL: str('info'),
  DATA_DIR: str('./data'),
  /** 32 bytes as hex (64 chars) or base64. If absent, read/generate DATA_DIR/secret.key. */
  MASTER_KEY: str(),
  FRIGATE_URL: str('http://frigate:5000'),
  GO2RTC_URL: str('http://frigate:1984'),
  /** Optional full go2rtc MSE websocket URL (e.g. ws://frigate:5000/live/mse/api/ws). */
  GO2RTC_WS_URL: str(),
  /** Directory shared with Frigate's /config volume. */
  FRIGATE_CONFIG_DIR: str('./data/frigate-config'),
  /** Frigate's /media/frigate, mounted read-only in core to measure snapshots (clips/). */
  FRIGATE_MEDIA_DIR: str('./data/frigate-media'),
  /** Uploads are refused when the disk has less free space than this (MB). */
  MIN_FREE_UPLOAD_MB: z.preprocess(emptyToUndef, z.coerce.number().int().min(0).default(1024)),
  FRIGATE_CONFIG_VERSION: str('0.17-0'),
  /**
   * Max simultaneous annotated (MJPEG) streams per camera; each one costs Frigate CPU.
   * 0 disables the annotated view (every request → 503): used to test the player fallback.
   */
  ANNOTATED_MAX_PER_CAMERA: z.preprocess(emptyToUndef, z.coerce.number().int().min(0).default(4)),
  FRIGATE_APPLY_TIMEOUT_S: z.preprocess(emptyToUndef, z.coerce.number().int().default(60)),
  MQTT_URL: str('mqtt://mosquitto:1883'),
  MQTT_USER: str(),
  MQTT_PASSWORD: str(),
  MQTT_TOPIC_PREFIX: str('frigate'),
  ADMIN_DIR: str('../admin/dist'),
  PLAYER_DIR: str('../player'),
  COOKIE_SECURE: z.preprocess(emptyToUndef, z.enum(['auto', 'true', 'false']).default('auto')),
  FFMPEG_PATH: str('ffmpeg'),
  FFPROBE_PATH: str('ffprobe'),
  TZ: str('America/Santiago'),
  LICENSE_PUBLIC_KEY: str(),
  VIGICAST_VERSION: str(),
});

export type Env = z.infer<typeof schema> & {
  dataDir: string;
  dbFile: string;
  mediaDir: string;
  frigateConfigDir: string;
  frigateMediaDir: string;
  adminDir: string;
  playerDir: string;
};

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = schema.parse(source);
  const dataDir = path.resolve(parsed.DATA_DIR);
  return {
    ...parsed,
    dataDir,
    dbFile: path.join(dataDir, 'vigicast.db'),
    mediaDir: path.join(dataDir, 'media'),
    frigateConfigDir: path.resolve(parsed.FRIGATE_CONFIG_DIR),
    frigateMediaDir: path.resolve(parsed.FRIGATE_MEDIA_DIR),
    adminDir: path.resolve(parsed.ADMIN_DIR),
    playerDir: path.resolve(parsed.PLAYER_DIR),
  };
}
