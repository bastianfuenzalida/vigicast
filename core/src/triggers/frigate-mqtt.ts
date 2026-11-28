import mqtt, { type MqttClient } from 'mqtt';
import type { Logger } from 'pino';
import { BaseTriggerSource, type TriggerSourceStatus } from './types.js';

export interface ZoneMapEntry {
  cameraId: number;
  zoneId: number | null;
  labels: string[];
}

export interface FrigateMqttOptions {
  url: string;
  username?: string;
  password?: string;
  topicPrefix: string;
  /** Maps Frigate camera/zone names (cam1, zone5) to VigiCast ids. Called lazily. */
  resolve: (name: string) => ZoneMapEntry | undefined;
}

/**
 * Subscribes to Frigate's occupancy topics:
 *   {prefix}/{zone|camera}/{label} → integer count of objects currently inside.
 * Emits active=true when the summed count of watched labels goes from 0 to >0 and false on the way back.
 */
export class FrigateMqttSource extends BaseTriggerSource {
  readonly id = 'frigate';
  readonly type = 'frigate';
  private client: MqttClient | null = null;
  private counts = new Map<string, Map<string, number>>();
  private active = new Map<string, boolean>();
  private connected = false;
  private frigateOnline: boolean | null = null;
  private error: string | null = null;

  constructor(
    private readonly opts: FrigateMqttOptions,
    private readonly log: Logger,
  ) {
    super();
  }

  async start() {
    const client = mqtt.connect(this.opts.url, {
      username: this.opts.username,
      password: this.opts.password,
      clientId: `vigicast-core-${Math.random().toString(16).slice(2, 8)}`,
      reconnectPeriod: 3000,
      connectTimeout: 10_000,
    });
    this.client = client;
    client.on('connect', () => {
      this.connected = true;
      this.error = null;
      this.log.info('MQTT connected');
      client.subscribe([`${this.opts.topicPrefix}/+/+`, `${this.opts.topicPrefix}/available`]);
    });
    client.on('close', () => {
      if (this.connected) this.log.warn('MQTT disconnected');
      this.connected = false;
      this.resetAll();
    });
    client.on('error', (e) => {
      this.error = e.message;
    });
    client.on('message', (topic, payload) => this.handleMessage(topic, payload.toString()));
  }

  async stop() {
    await this.client?.endAsync().catch(() => undefined);
    this.client = null;
  }

  /** Exposed for tests. */
  handleMessage(topic: string, payload: string) {
    const parts = topic.split('/');
    if (parts[0] !== this.opts.topicPrefix) return;
    if (parts.length === 2 && parts[1] === 'available') {
      this.frigateOnline = payload === 'online';
      if (!this.frigateOnline) this.resetAll();
      return;
    }
    if (parts.length !== 3) return;
    const [, name, label] = parts;
    if (label === 'all') return;
    const count = Number(payload);
    if (!Number.isFinite(count)) return;
    const entry = this.opts.resolve(name);
    if (!entry || !entry.labels.includes(label)) return;
    let labels = this.counts.get(name);
    if (!labels) this.counts.set(name, (labels = new Map()));
    labels.set(label, count);
    const total = [...labels.values()].reduce((a, b) => a + b, 0);
    this.setActive(name, entry, total > 0, label);
  }

  private setActive(name: string, entry: ZoneMapEntry, active: boolean, label?: string) {
    if ((this.active.get(name) ?? false) === active) return;
    this.active.set(name, active);
    this.emit({
      cameraId: entry.cameraId,
      zoneId: entry.zoneId,
      // Camera-wide events (frigate/camN/label) are NOT wildcards: only manual triggers are.
      anyZone: false,
      active,
      ts: Date.now(),
      source: 'frigate',
      label,
    });
  }

  /** When Frigate/MQTT goes away we cannot trust the counts: mark everything inactive. */
  private resetAll() {
    for (const [name, isActive] of this.active) {
      if (!isActive) continue;
      const entry = this.opts.resolve(name);
      if (entry) this.setActive(name, entry, false);
      else this.active.set(name, false);
    }
    this.counts.clear();
  }

  status(): TriggerSourceStatus {
    return {
      id: this.id,
      type: this.type,
      name: 'Frigate (MQTT)',
      connected: this.connected,
      lastEventAt: this.lastEventAt,
      error: this.error,
      details: {
        frigateOnline: this.frigateOnline,
        activeZones: [...this.active].filter(([, a]) => a).map(([n]) => n),
      },
    };
  }
}
