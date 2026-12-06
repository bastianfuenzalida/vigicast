import { eq, lt } from 'drizzle-orm';
import fs from 'node:fs';
import { pino } from 'pino';
import { buildApp } from './app.js';
import { SessionStore } from './auth/sessions.js';
import { CameraService } from './cameras/service.js';
import type { AppContext } from './context.js';
import { openDb } from './db/client.js';
import { cameras, detectionEvents, triggerSources, zones } from './db/schema.js';
import { loadEnv } from './env.js';
import { cameraKey, zoneKey } from './frigate/generator.js';
import { FrigateManager } from './frigate/manager.js';
import { Bus } from './lib/bus.js';
import { loadMasterKey, SecretBox } from './lib/crypto.js';
import { Ffmpeg } from './lib/ffmpeg.js';
import { MediaService } from './media/service.js';
import { PlayerHub } from './players/hub.js';
import { RuleRuntime } from './rules/runtime.js';
import { SettingsService } from './settings/service.js';
import { MqttHealthMonitor } from './system/mqtt-health.js';
import { StorageService } from './system/storage-service.js';
import { audit } from './auth/audit.js';
import { FrigateMqttSource, type ZoneMapEntry } from './triggers/frigate-mqtt.js';
import { ManualSource } from './triggers/manual.js';
import { TriggerManager } from './triggers/manager.js';

function readVersion(): string {
  try {
    const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    return pkg.version as string;
  } catch {
    return '0.0.0';
  }
}

async function main() {
  const env = loadEnv();
  const log = pino({
    level: env.LOG_LEVEL,
    redact: {
      paths: ['req.headers.cookie', 'req.headers.authorization', '*.password', '*.token'],
      censor: '***',
    },
    ...(env.NODE_ENV === 'development'
      ? { transport: { target: 'pino-pretty', options: { colorize: true } } }
      : {}),
  });
  const version = env.VIGICAST_VERSION ?? readVersion();
  log.info({ version, dataDir: env.dataDir }, 'Starting VigiCast core');

  fs.mkdirSync(env.dataDir, { recursive: true });
  const { key, source } = loadMasterKey(env.MASTER_KEY, env.dataDir);
  if (source === 'generated')
    log.warn('Generated a new MASTER_KEY in DATA_DIR/secret.key — back it up!');

  const { db, sqlite } = openDb(env.dbFile);
  const bus = new Bus();
  const secrets = new SecretBox(key);
  const settings = new SettingsService(db, bus, { timezone: env.TZ });
  const ffmpeg = new Ffmpeg(env.FFMPEG_PATH, env.FFPROBE_PATH);
  const cameraService = new CameraService(db, secrets, ffmpeg, env.GO2RTC_URL);

  // Seed the built-in trigger sources (phase 2 adapters add rows with their own config).
  for (const t of [
    { type: 'frigate', name: 'Frigate (MQTT)' },
    { type: 'manual', name: 'Manual' },
  ]) {
    if (!db.select().from(triggerSources).where(eq(triggerSources.type, t.type)).get()) {
      db.insert(triggerSources)
        .values({ ...t, config: {} })
        .run();
    }
  }

  const frigate = new FrigateManager(
    db,
    cameraService,
    settings,
    {
      frigateUrl: env.FRIGATE_URL,
      configDir: env.frigateConfigDir,
      mqttUrl: env.MQTT_URL,
      mqttTopicPrefix: env.MQTT_TOPIC_PREFIX,
      mqttWithCredentials: !!env.MQTT_USER,
      configVersion: env.FRIGATE_CONFIG_VERSION,
      applyTimeoutS: env.FRIGATE_APPLY_TIMEOUT_S,
    },
    log.child({ mod: 'frigate' }),
  );

  // Frigate name → VigiCast ids, rebuilt whenever cameras/zones change.
  let zoneMap = new Map<string, ZoneMapEntry>();
  const rebuildZoneMap = () => {
    const m = new Map<string, ZoneMapEntry>();
    const allZones = db.select().from(zones).all();
    for (const c of db.select().from(cameras).all()) {
      const camZones = allZones.filter((z) => z.cameraId === c.id && z.enabled);
      m.set(cameraKey(c.id), {
        cameraId: c.id,
        zoneId: null,
        labels: [...new Set(['person', ...camZones.flatMap((z) => z.objects)])],
      });
      for (const z of camZones)
        m.set(zoneKey(z.id), { cameraId: c.id, zoneId: z.id, labels: z.objects });
    }
    zoneMap = m;
  };
  rebuildZoneMap();

  const triggers = new TriggerManager(log.child({ mod: 'triggers' }));
  const manual = new ManualSource();
  triggers.register(
    new FrigateMqttSource(
      {
        url: env.MQTT_URL,
        username: env.MQTT_USER,
        password: env.MQTT_PASSWORD,
        topicPrefix: env.MQTT_TOPIC_PREFIX,
        resolve: (n) => zoneMap.get(n),
      },
      log.child({ mod: 'mqtt' }),
    ),
  );
  triggers.register(manual);

  const rules = new RuleRuntime(db, settings, log.child({ mod: 'rules' }));
  const players = new PlayerHub(db, settings, rules, log.child({ mod: 'players' }));
  const media = new MediaService(db, ffmpeg, bus, env.mediaDir, log.child({ mod: 'media' }));
  const sessions = new SessionStore(db);

  const mqttHealth = new MqttHealthMonitor(Date.now());
  const storage = new StorageService(
    db,
    settings,
    env.dataDir,
    env.frigateMediaDir,
    log.child({ mod: 'storage' }),
  );
  const ctx: AppContext = {
    env,
    version,
    startedAt: Date.now(),
    log,
    db,
    sqlite,
    bus,
    secrets,
    settings,
    sessions,
    ffmpeg,
    cameras: cameraService,
    frigate,
    triggers,
    manual,
    rules,
    players,
    media,
    mqttHealth,
    storage,
  };

  // Wiring
  rules.onDisplayChange((c) => players.setDisplay(c.screenId, c.display));
  triggers.onEvent((e) => rules.handleTrigger(e));
  bus.on('rules:changed', () => {
    rules.reload();
    players.pushAllConfigs();
  });
  bus.on('cameras:changed', () => {
    rebuildZoneMap();
    players.pushAllConfigs();
  });
  bus.on('zones:changed', rebuildZoneMap);
  bus.on('playlist:changed', (id) => players.pushConfigForPlaylist(id));
  bus.on('media:ready', (id) => players.pushConfigForMedia(id));

  try {
    frigate.ensureInitialConfig();
  } catch (err) {
    log.error({ err }, 'Could not write initial Frigate config');
  }
  media.resume();
  rules.start();
  await triggers.startAll();

  // Housekeeping: retention of detection events + expired sessions.
  const housekeeping = () => {
    const cutoff = Date.now() - settings.get().retentionDays * 86_400_000;
    db.delete(detectionEvents).where(lt(detectionEvents.ts, cutoff)).run();
    sessions.purgeExpired();
  };
  housekeeping();
  // disk / content / snapshots usage every 5 min; level changes (20 % / 10 % free) → audit log
  storage.start();
  const hk = setInterval(housekeeping, 3600_000);

  // MQTT watchdog: without the bus no detection reaches the rules. Alert after 60 s down
  // (panel shows it from /api/system/status) and write both transitions to the audit log.
  const mqttWatch = setInterval(() => {
    const src = triggers.status().find((s) => s.type === 'frigate');
    const { transition, downForMs } = mqttHealth.check(Date.now(), !!src?.connected);
    if (transition === 'down') {
      log.error(
        { downForS: Math.round(downForMs / 1000), err: src?.error },
        'MQTT bus down: detection inactive',
      );
      audit(db, null, 'mqtt_down', 'system', null, {
        downForS: Math.round(downForMs / 1000),
        error: src?.error ?? null,
      });
    } else if (transition === 'restored') {
      log.info({ downForS: Math.round(downForMs / 1000) }, 'MQTT bus restored');
      audit(db, null, 'mqtt_restored', 'system', null, { downForS: Math.round(downForMs / 1000) });
    }
  }, 5000);

  const app = await buildApp(ctx);
  await app.listen({ host: env.HOST, port: env.PORT });

  const shutdown = async (signal: string) => {
    log.info({ signal }, 'Shutting down');
    clearInterval(hk);
    clearInterval(mqttWatch);
    storage.stop();
    rules.stop();
    players.close();
    await triggers.stopAll();
    await app.close().catch(() => undefined);
    sqlite.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
