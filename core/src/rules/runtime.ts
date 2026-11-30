import type { Logger } from 'pino';
import type { DB } from '../db/client.js';
import { detectionEvents, ruleScreens, ruleSources, rules } from '../db/schema.js';
import { isWithinSchedule } from '../lib/schedule.js';
import type { SettingsService } from '../settings/service.js';
import type { TriggerEvent } from '../triggers/types.js';
import { RuleEngine, type DisplayChange, type EngineRule, type ScreenDisplay } from './engine.js';

export function loadEngineRules(db: DB): EngineRule[] {
  const sources = db.select().from(ruleSources).all();
  const screens = db.select().from(ruleScreens).all();
  return db
    .select()
    .from(rules)
    .all()
    .map((r) => ({
      id: r.id,
      enabled: r.enabled,
      mode: r.mode,
      pipPosition: r.pipPosition,
      pipSize: r.pipSize,
      dwellMs: r.dwellSeconds * 1000,
      cooldownMs: r.cooldownSeconds * 1000,
      priority: r.priority,
      schedule: r.schedule ?? null,
      sources: sources
        .filter((s) => s.ruleId === r.id)
        .map((s) => ({ cameraId: s.cameraId, zoneId: s.zoneId ?? null })),
      screenIds: screens.filter((s) => s.ruleId === r.id).map((s) => s.screenId),
      bannerText: r.bannerText,
      sound: r.sound,
      pauseAds: r.pauseAds,
      viewMode: r.viewMode,
      fitMode: r.fitMode,
      maxShowMs: r.maxShowSeconds * 1000,
    }));
}

/** Wires trigger events → RuleEngine → screen display changes, with a ticking clock. */
export class RuleRuntime {
  readonly engine: RuleEngine;
  private timer: NodeJS.Timeout | null = null;
  private listeners: ((c: DisplayChange) => void)[] = [];

  constructor(
    private readonly db: DB,
    private readonly settings: SettingsService,
    private readonly log: Logger,
  ) {
    this.engine = new RuleEngine((rule, now) =>
      isWithinSchedule(rule.schedule, new Date(now), this.settings.get().timezone),
    );
  }

  onDisplayChange(fn: (c: DisplayChange) => void) {
    this.listeners.push(fn);
  }

  start() {
    this.reload();
    this.timer = setInterval(() => this.emit(this.engine.tick(Date.now())), 250);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  reload() {
    this.emit(this.engine.setRules(loadEngineRules(this.db), Date.now()));
  }

  handleTrigger(e: TriggerEvent) {
    this.log.debug({ event: e }, 'trigger');
    if (e.active) {
      try {
        this.db
          .insert(detectionEvents)
          .values({
            ts: e.ts,
            cameraId: e.cameraId,
            zoneId: e.zoneId,
            source: e.source,
            label: e.label ?? null,
            active: true,
          })
          .run();
      } catch (err) {
        this.log.warn({ err }, 'Could not record detection event');
      }
    }
    this.emit(this.engine.handleEvent(e, Date.now()));
  }

  displayFor(screenId: number): ScreenDisplay | null {
    return this.engine.getDisplay(screenId);
  }

  private emit(changes: DisplayChange[]) {
    for (const c of changes) for (const l of this.listeners) l(c);
  }
}
