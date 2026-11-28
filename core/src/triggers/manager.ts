import type { Logger } from 'pino';
import type { TriggerEvent, TriggerSource } from './types.js';

/** Owns every trigger source and fans their normalised events out to subscribers. */
export class TriggerManager {
  private sources = new Map<string, TriggerSource>();
  private handlers: ((e: TriggerEvent) => void)[] = [];

  constructor(private readonly log: Logger) {}

  register(source: TriggerSource) {
    this.sources.set(source.id, source);
    source.onEvent((e) => {
      for (const h of this.handlers) {
        try {
          h(e);
        } catch (err) {
          this.log.error({ err }, 'Trigger handler failed');
        }
      }
    });
  }

  get<T extends TriggerSource>(id: string): T | undefined {
    return this.sources.get(id) as T | undefined;
  }

  onEvent(handler: (e: TriggerEvent) => void) {
    this.handlers.push(handler);
  }

  async startAll() {
    for (const s of this.sources.values()) {
      await s
        .start()
        .catch((err) => this.log.error({ err, source: s.id }, 'Trigger source failed to start'));
    }
  }

  async stopAll() {
    for (const s of this.sources.values()) await s.stop().catch(() => undefined);
  }

  status() {
    return [...this.sources.values()].map((s) => s.status());
  }
}
