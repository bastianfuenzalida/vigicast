/**
 * Tracks whether core is connected to the MQTT bus (Frigate → core). Without MQTT no detection
 * reaches the rules, so the panel shows a red alert once the bus has been down for
 * `thresholdMs` (default 60 s) and the transitions are written to the audit log.
 *
 * Pure: feed it samples with check(now, connected); it returns the transition, if any.
 * Down time counts from the monitor's creation, so "never connected since boot" also alerts.
 */
export type MqttTransition = 'down' | 'restored' | null;

export interface MqttHealthState {
  connected: boolean;
  /** Since when the bus is down (epoch ms), null while connected. */
  downSince: number | null;
  /** True once down for longer than the threshold (until it reconnects). */
  alert: boolean;
  thresholdMs: number;
}

export class MqttHealthMonitor {
  private connected = false;
  private downSince: number | null;
  private alert = false;

  constructor(
    startedAt: number,
    readonly thresholdMs = 60_000,
  ) {
    this.downSince = startedAt;
  }

  check(now: number, connected: boolean): { transition: MqttTransition; downForMs: number } {
    if (connected) {
      const downForMs = this.downSince === null ? 0 : now - this.downSince;
      const transition: MqttTransition = this.alert ? 'restored' : null;
      this.connected = true;
      this.downSince = null;
      this.alert = false;
      return { transition, downForMs };
    }
    if (this.downSince === null) this.downSince = now;
    this.connected = false;
    const downForMs = now - this.downSince;
    if (!this.alert && downForMs >= this.thresholdMs) {
      this.alert = true;
      return { transition: 'down', downForMs };
    }
    return { transition: null, downForMs };
  }

  state(): MqttHealthState {
    return {
      connected: this.connected,
      downSince: this.downSince,
      alert: this.alert,
      thresholdMs: this.thresholdMs,
    };
  }
}
