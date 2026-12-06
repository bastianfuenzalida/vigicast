import type Database from 'better-sqlite3';
import type { Logger } from 'pino';
import type { SessionStore } from './auth/sessions.js';
import type { CameraService } from './cameras/service.js';
import type { DB } from './db/client.js';
import type { Env } from './env.js';
import type { FrigateManager } from './frigate/manager.js';
import type { Bus } from './lib/bus.js';
import type { SecretBox } from './lib/crypto.js';
import type { Ffmpeg } from './lib/ffmpeg.js';
import type { MediaService } from './media/service.js';
import type { MqttHealthMonitor } from './system/mqtt-health.js';
import type { PlayerHub } from './players/hub.js';
import type { RuleRuntime } from './rules/runtime.js';
import type { SettingsService } from './settings/service.js';
import type { ManualSource } from './triggers/manual.js';
import type { TriggerManager } from './triggers/manager.js';

export interface AppContext {
  env: Env;
  version: string;
  startedAt: number;
  log: Logger;
  db: DB;
  sqlite: Database.Database;
  bus: Bus;
  secrets: SecretBox;
  settings: SettingsService;
  sessions: SessionStore;
  ffmpeg: Ffmpeg;
  cameras: CameraService;
  frigate: FrigateManager;
  triggers: TriggerManager;
  manual: ManualSource;
  rules: RuleRuntime;
  players: PlayerHub;
  media: MediaService;
  mqttHealth: MqttHealthMonitor;
}
