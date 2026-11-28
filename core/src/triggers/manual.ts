import { BaseTriggerSource, type TriggerSourceStatus } from './types.js';

/** "Mostrar cámara" button in the panel: simulates a detection for N seconds. */
export class ManualSource extends BaseTriggerSource {
  readonly id = 'manual';
  readonly type = 'manual';
  private timers = new Map<number, NodeJS.Timeout>();

  async start() {}

  async stop() {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }

  fire(cameraId: number, durationSeconds: number) {
    const prev = this.timers.get(cameraId);
    if (prev) clearTimeout(prev);
    this.emit({
      cameraId,
      zoneId: null,
      anyZone: true,
      active: true,
      ts: Date.now(),
      source: 'manual',
    });
    this.timers.set(
      cameraId,
      setTimeout(() => {
        this.timers.delete(cameraId);
        this.emit({
          cameraId,
          zoneId: null,
          anyZone: true,
          active: false,
          ts: Date.now(),
          source: 'manual',
        });
      }, durationSeconds * 1000),
    );
  }

  release(cameraId: number) {
    const prev = this.timers.get(cameraId);
    if (!prev) return;
    clearTimeout(prev);
    this.timers.delete(cameraId);
    this.emit({
      cameraId,
      zoneId: null,
      anyZone: true,
      active: false,
      ts: Date.now(),
      source: 'manual',
    });
  }

  status(): TriggerSourceStatus {
    return {
      id: this.id,
      type: this.type,
      name: 'Manual',
      connected: true,
      lastEventAt: this.lastEventAt,
    };
  }
}
