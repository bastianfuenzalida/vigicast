import type { PipPosition, RuleMode, ScheduleWindow, ViewMode, FitMode } from '../db/schema.js';
import type { TriggerEvent } from '../triggers/types.js';

export interface EngineRule {
  id: number;
  enabled: boolean;
  mode: RuleMode;
  pipPosition: PipPosition;
  pipSize: number;
  dwellMs: number;
  cooldownMs: number;
  priority: number;
  schedule: ScheduleWindow[] | null;
  /** zoneId null = any detection of that camera. */
  sources: { cameraId: number; zoneId: number | null }[];
  screenIds: number[];
  bannerText: string | null;
  sound: string;
  pauseAds: boolean;
  viewMode: ViewMode;
  fitMode: FitMode;
  /**
   * Hard limit for a single activation (safety net if the "0"/inactive message is lost).
   * 0 = no limit. Default 300 000 (5 min).
   */
  maxShowMs: number;
}

export const DEFAULT_MAX_SHOW_MS = 300_000;

export interface ScreenDisplay {
  ruleId: number;
  mode: RuleMode;
  pipPosition: PipPosition;
  pipSize: number;
  cameraIds: number[];
  bannerText: string | null;
  sound: string;
  pauseAds: boolean;
  viewMode: ViewMode;
  fitMode: FitMode;
}

export interface DisplayChange {
  screenId: number;
  display: ScreenDisplay | null;
}

interface Activation {
  ruleId: number;
  cameraId: number;
  /** Presence keys currently active: zone id, CAMERA_KEY (whole frame) or MANUAL_KEY. */
  zones: Set<string>;
  since: number;
  hideAt: number | null;
}

export const MAX_SPLIT = 4;
const CAMERA_KEY = '*';
const MANUAL_KEY = 'manual';

/** anyZone is only emitted by the manual trigger; Frigate camera-wide events have zoneId=null. */
const presenceKey = (e: TriggerEvent) =>
  e.anyZone === true ? MANUAL_KEY : e.zoneId === null ? CAMERA_KEY : String(e.zoneId);

const sourceMatches = (s: EngineRule['sources'][number], e: TriggerEvent) =>
  s.cameraId === e.cameraId && (s.zoneId === null || e.anyZone === true || s.zoneId === e.zoneId);

/** Whether a presence key is still covered by the rule's sources for that camera. */
function keyAllowed(rule: EngineRule, cameraId: number, key: string): boolean {
  if (key === MANUAL_KEY) return true;
  return rule.sources.some(
    (s) => s.cameraId === cameraId && (s.zoneId === null || String(s.zoneId) === key),
  );
}

/**
 * Pure, clock-injected rule engine. Core is the single source of truth for what each screen
 * shows; players only execute the resulting show/hide commands.
 *
 * - A matching active event starts an activation for (rule, camera) unless the rule is outside
 *   its schedule or in cooldown.
 * - When every zone of the activation is inactive, it is kept for dwellMs and then removed;
 *   cooldownMs then blocks new activations of that (rule, camera).
 * - Per screen, the activation with the highest priority wins (ties: the oldest stays, to
 *   avoid flapping). In split mode, every active camera on that screen is shown (max 4).
 */
export class RuleEngine {
  private rules = new Map<number, EngineRule>();
  private acts = new Map<string, Activation>();
  private cooldowns = new Map<string, number>();
  private displays = new Map<number, ScreenDisplay>();

  constructor(
    private readonly inSchedule: (rule: EngineRule, now: number) => boolean = () => true,
  ) {}

  setRules(rules: EngineRule[], now: number = Date.now()): DisplayChange[] {
    this.rules = new Map(rules.map((r) => [r.id, r]));
    for (const [key, a] of this.acts) {
      const r = this.rules.get(a.ruleId);
      if (!r || !r.enabled || !r.sources.some((s) => s.cameraId === a.cameraId)) {
        this.acts.delete(key);
        continue;
      }
      // Drop presence from zones the (edited) rule no longer watches; if nothing is left,
      // let it dwell out normally instead of staying stuck forever.
      for (const z of [...a.zones]) if (!keyAllowed(r, a.cameraId, z)) a.zones.delete(z);
      if (a.zones.size === 0 && a.hideAt === null) a.hideAt = now + r.dwellMs;
    }
    for (const key of this.cooldowns.keys()) {
      if (!this.rules.has(Number(key.split(':')[0]))) this.cooldowns.delete(key);
    }
    return this.recompute();
  }

  handleEvent(e: TriggerEvent, now: number): DisplayChange[] {
    const pKey = presenceKey(e);
    if (!e.active) {
      // "Left" is applied to every activation of the camera, independent of the current rule
      // sources: if a rule was edited meanwhile, the exit must still be honoured.
      for (const act of this.acts.values()) {
        if (act.cameraId !== e.cameraId || !act.zones.delete(pKey)) continue;
        const rule = this.rules.get(act.ruleId);
        if (act.zones.size === 0 && act.hideAt === null) act.hideAt = now + (rule?.dwellMs ?? 0);
      }
      return this.recompute();
    }
    for (const rule of this.rules.values()) {
      if (!rule.enabled || !rule.sources.some((s) => sourceMatches(s, e))) continue;
      const key = `${rule.id}:${e.cameraId}`;
      const act = this.acts.get(key);
      if (act) {
        act.zones.add(pKey);
        act.hideAt = null;
        continue;
      }
      if (!this.inSchedule(rule, now)) continue;
      const cd = this.cooldowns.get(key);
      if (cd !== undefined && cd > now) continue;
      this.acts.set(key, {
        ruleId: rule.id,
        cameraId: e.cameraId,
        zones: new Set([pKey]),
        since: now,
        hideAt: null,
      });
    }
    return this.recompute();
  }

  /**
   * Expires dwell timers, schedule ends and maxShowMs. Call periodically (and in tests with a
   * fake clock). Both normal ends and maxShowMs cut-offs start the cooldown.
   */
  tick(now: number): DisplayChange[] {
    for (const [key, a] of this.acts) {
      const rule = this.rules.get(a.ruleId);
      if (!rule) {
        this.acts.delete(key);
        continue;
      }
      if (a.hideAt === null && !this.inSchedule(rule, now)) a.hideAt = now;
      const overMax = rule.maxShowMs > 0 && now - a.since >= rule.maxShowMs;
      if (overMax || (a.hideAt !== null && a.hideAt <= now)) {
        this.acts.delete(key);
        if (rule.cooldownMs > 0) this.cooldowns.set(key, now + rule.cooldownMs);
      }
    }
    for (const [key, until] of this.cooldowns) if (until <= now) this.cooldowns.delete(key);
    return this.recompute();
  }

  /** Immediately drops every activation for a screen-independent reset (e.g. rules wiped). */
  clear(): DisplayChange[] {
    this.acts.clear();
    return this.recompute();
  }

  getDisplay(screenId: number): ScreenDisplay | null {
    return this.displays.get(screenId) ?? null;
  }

  activeCount(): number {
    return this.acts.size;
  }

  private recompute(): DisplayChange[] {
    const byScreen = new Map<number, Activation[]>();
    for (const a of this.acts.values()) {
      const rule = this.rules.get(a.ruleId);
      if (!rule) continue;
      for (const sid of rule.screenIds) {
        let list = byScreen.get(sid);
        if (!list) byScreen.set(sid, (list = []));
        list.push(a);
      }
    }

    const next = new Map<number, ScreenDisplay>();
    for (const [sid, list] of byScreen) {
      list.sort((x, y) => {
        const rx = this.rules.get(x.ruleId)!;
        const ry = this.rules.get(y.ruleId)!;
        return (
          ry.priority - rx.priority ||
          x.since - y.since ||
          x.ruleId - y.ruleId ||
          x.cameraId - y.cameraId
        );
      });
      const top = list[0];
      const rule = this.rules.get(top.ruleId)!;
      const cameraIds =
        rule.mode === 'split'
          ? [...new Set(list.map((a) => a.cameraId))].slice(0, MAX_SPLIT)
          : [top.cameraId];
      next.set(sid, {
        ruleId: rule.id,
        mode: rule.mode,
        pipPosition: rule.pipPosition,
        pipSize: rule.pipSize,
        cameraIds,
        bannerText: rule.bannerText,
        sound: rule.sound,
        pauseAds: rule.pauseAds,
        viewMode: rule.viewMode,
        fitMode: rule.fitMode,
      });
    }

    const changes: DisplayChange[] = [];
    for (const sid of new Set([...this.displays.keys(), ...next.keys()])) {
      const before = this.displays.get(sid);
      const after = next.get(sid);
      if (JSON.stringify(before ?? null) !== JSON.stringify(after ?? null)) {
        changes.push({ screenId: sid, display: after ?? null });
      }
    }
    this.displays = next;
    return changes;
  }
}
