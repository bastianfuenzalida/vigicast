/**
 * Normalised trigger event emitted by every source.
 * zoneId = null means "camera-wide" (any detection on the frame).
 */
export interface TriggerEvent {
  cameraId: number;
  zoneId: number | null;
  active: boolean;
  ts: number;
  source: string;
  label?: string;
  /** Matches every rule of the camera regardless of zone (manual triggers). */
  anyZone?: boolean;
  /** Phase 2: snapshot JPEG reference. */
  snapshot?: string;
}

export interface TriggerSourceStatus {
  id: string;
  type: string;
  name: string;
  connected: boolean;
  lastEventAt: number | null;
  error?: string | null;
  details?: Record<string, unknown>;
}

/**
 * Adapter contract. Phase 1: frigate, manual. Phase 2: dahua_native (eventManager.cgi long-poll),
 * hikvision_isapi (alertStream) and webhook implement the same interface.
 */
export interface TriggerSource {
  readonly id: string;
  readonly type: string;
  start(): Promise<void>;
  stop(): Promise<void>;
  onEvent(handler: (e: TriggerEvent) => void): void;
  status(): TriggerSourceStatus;
}

/** Base class with handler bookkeeping. */
export abstract class BaseTriggerSource implements TriggerSource {
  private handlers: ((e: TriggerEvent) => void)[] = [];
  protected lastEventAt: number | null = null;
  abstract readonly id: string;
  abstract readonly type: string;
  abstract start(): Promise<void>;
  abstract stop(): Promise<void>;
  abstract status(): TriggerSourceStatus;

  onEvent(handler: (e: TriggerEvent) => void): void {
    this.handlers.push(handler);
  }

  protected emit(e: TriggerEvent) {
    this.lastEventAt = e.ts;
    for (const h of this.handlers) h(e);
  }
}
