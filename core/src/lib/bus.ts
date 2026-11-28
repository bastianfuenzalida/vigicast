import { EventEmitter } from 'node:events';

export interface BusEvents {
  'rules:changed': [];
  'screens:changed': [];
  'cameras:changed': [];
  'zones:changed': [];
  'playlist:changed': [playlistId: number];
  'media:ready': [mediaId: number];
  'settings:changed': [];
}

/** Small typed event bus for in-process notifications between services. */
export class Bus {
  private ee = new EventEmitter();
  constructor() {
    this.ee.setMaxListeners(50);
  }
  on<K extends keyof BusEvents>(event: K, fn: (...args: BusEvents[K]) => void): void {
    this.ee.on(event, fn as (...a: unknown[]) => void);
  }
  emit<K extends keyof BusEvents>(event: K, ...args: BusEvents[K]): void {
    this.ee.emit(event, ...args);
  }
}
