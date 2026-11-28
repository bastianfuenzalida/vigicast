import { describe, expect, it } from 'vitest';
import { RuleEngine, type EngineRule } from '../src/rules/engine.js';
import type { TriggerEvent } from '../src/triggers/types.js';

const rule = (over: Partial<EngineRule> = {}): EngineRule => ({
  id: 1,
  enabled: true,
  mode: 'pip',
  pipPosition: 'br',
  pipSize: 35,
  dwellMs: 8000,
  cooldownMs: 0,
  priority: 0,
  schedule: null,
  sources: [{ cameraId: 10, zoneId: 100 }],
  screenIds: [1],
  bannerText: null,
  sound: 'none',
  pauseAds: false,
  ...over,
});

const ev = (
  cameraId: number,
  zoneId: number | null,
  active: boolean,
  extra: Partial<TriggerEvent> = {},
): TriggerEvent => ({
  cameraId,
  zoneId,
  active,
  ts: 0,
  source: 'test',
  ...extra,
});

describe('RuleEngine — permanencia (dwell)', () => {
  it('shows on activation and hides exactly after the dwell time', () => {
    const e = new RuleEngine();
    e.setRules([rule()]);
    const on = e.handleEvent(ev(10, 100, true), 1000);
    expect(on).toEqual([
      {
        screenId: 1,
        display: expect.objectContaining({ ruleId: 1, cameraIds: [10], mode: 'pip' }),
      },
    ]);

    expect(e.handleEvent(ev(10, 100, false), 2000)).toEqual([]); // still visible during dwell
    expect(e.tick(9999)).toEqual([]);
    expect(e.getDisplay(1)).not.toBeNull();
    expect(e.tick(10_000)).toEqual([{ screenId: 1, display: null }]);
    expect(e.getDisplay(1)).toBeNull();
  });

  it('a new detection during dwell cancels the hide', () => {
    const e = new RuleEngine();
    e.setRules([rule()]);
    e.handleEvent(ev(10, 100, true), 0);
    e.handleEvent(ev(10, 100, false), 1000);
    e.handleEvent(ev(10, 100, true), 5000);
    expect(e.tick(20_000)).toEqual([]);
    expect(e.getDisplay(1)?.cameraIds).toEqual([10]);
    e.handleEvent(ev(10, 100, false), 21_000);
    expect(e.tick(28_999)).toEqual([]);
    expect(e.tick(29_000)).toEqual([{ screenId: 1, display: null }]);
  });

  it('waits for every zone of the camera to clear before starting the dwell', () => {
    const e = new RuleEngine();
    e.setRules([rule({ sources: [{ cameraId: 10, zoneId: null }], dwellMs: 1000 })]);
    e.handleEvent(ev(10, 100, true), 0);
    e.handleEvent(ev(10, 101, true), 100);
    e.handleEvent(ev(10, 100, false), 200);
    expect(e.tick(5000)).toEqual([]); // zone 101 still occupied
    e.handleEvent(ev(10, 101, false), 6000);
    expect(e.tick(6999)).toEqual([]);
    expect(e.tick(7000)).toEqual([{ screenId: 1, display: null }]);
  });

  it('dwell 0 hides on the next tick', () => {
    const e = new RuleEngine();
    e.setRules([rule({ dwellMs: 0 })]);
    e.handleEvent(ev(10, 100, true), 0);
    e.handleEvent(ev(10, 100, false), 500);
    expect(e.tick(500)).toEqual([{ screenId: 1, display: null }]);
  });
});

describe('RuleEngine — cooldown', () => {
  it('ignores new activations during the cooldown and accepts them afterwards', () => {
    const e = new RuleEngine();
    e.setRules([rule({ dwellMs: 1000, cooldownMs: 30_000 })]);
    e.handleEvent(ev(10, 100, true), 0);
    e.handleEvent(ev(10, 100, false), 1000);
    expect(e.tick(2000)).toEqual([{ screenId: 1, display: null }]);

    expect(e.handleEvent(ev(10, 100, true), 10_000)).toEqual([]);
    e.handleEvent(ev(10, 100, false), 11_000);
    e.tick(31_999);
    expect(e.getDisplay(1)).toBeNull();

    const again = e.handleEvent(ev(10, 100, true), 32_000);
    expect(again).toHaveLength(1);
    expect(again[0].display?.cameraIds).toEqual([10]);
  });

  it('cooldown is per (rule, camera): another camera of the same rule is unaffected', () => {
    const e = new RuleEngine();
    e.setRules([
      rule({
        dwellMs: 0,
        cooldownMs: 60_000,
        sources: [
          { cameraId: 10, zoneId: null },
          { cameraId: 11, zoneId: null },
        ],
      }),
    ]);
    e.handleEvent(ev(10, null, true), 0);
    e.handleEvent(ev(10, null, false), 0);
    e.tick(1);
    const c = e.handleEvent(ev(11, null, true), 1000);
    expect(c[0].display?.cameraIds).toEqual([11]);
  });
});

describe('RuleEngine — prioridad', () => {
  const two = () => [
    rule({ id: 1, priority: 0, sources: [{ cameraId: 10, zoneId: null }], dwellMs: 1000 }),
    rule({
      id: 2,
      priority: 5,
      mode: 'full',
      sources: [{ cameraId: 20, zoneId: null }],
      dwellMs: 1000,
    }),
  ];

  it('the higher priority rule takes over the screen and falls back when it ends', () => {
    const e = new RuleEngine();
    e.setRules(two());
    e.handleEvent(ev(10, null, true), 0);
    expect(e.getDisplay(1)?.cameraIds).toEqual([10]);
    const over = e.handleEvent(ev(20, null, true), 100);
    expect(over[0].display).toMatchObject({ ruleId: 2, mode: 'full', cameraIds: [20] });

    e.handleEvent(ev(20, null, false), 200);
    const back = e.tick(1200);
    expect(back[0].display).toMatchObject({ ruleId: 1, cameraIds: [10] });
  });

  it('a lower priority activation does not interrupt', () => {
    const e = new RuleEngine();
    e.setRules(two());
    e.handleEvent(ev(20, null, true), 0);
    expect(e.handleEvent(ev(10, null, true), 100)).toEqual([]);
    expect(e.getDisplay(1)?.ruleId).toBe(2);
  });

  it('on equal priority the camera already on screen stays (no flapping)', () => {
    const e = new RuleEngine();
    e.setRules([
      rule({
        id: 1,
        sources: [
          { cameraId: 10, zoneId: null },
          { cameraId: 11, zoneId: null },
        ],
      }),
    ]);
    e.handleEvent(ev(10, null, true), 0);
    expect(e.handleEvent(ev(11, null, true), 100)).toEqual([]);
    expect(e.getDisplay(1)?.cameraIds).toEqual([10]);
  });

  it('split mode shows every active camera on the screen (max 4)', () => {
    const e = new RuleEngine();
    const cams = [10, 11, 12, 13, 14];
    e.setRules([
      rule({ mode: 'split', sources: cams.map((c) => ({ cameraId: c, zoneId: null })) }),
    ]);
    cams.forEach((c, i) => e.handleEvent(ev(c, null, true), i));
    expect(e.getDisplay(1)?.cameraIds).toEqual([10, 11, 12, 13]);
  });
});

describe('RuleEngine — matching, schedule, screens', () => {
  it('zone-specific sources ignore other zones; manual (anyZone) matches all', () => {
    const e = new RuleEngine();
    e.setRules([rule()]);
    expect(e.handleEvent(ev(10, 999, true), 0)).toEqual([]);
    expect(e.handleEvent(ev(10, null, true), 0)).toEqual([]);
    expect(e.handleEvent(ev(10, null, true, { anyZone: true }), 0)).toHaveLength(1);
  });

  it('outside its schedule a rule does not activate, and ends when the schedule closes', () => {
    let open = false;
    const e = new RuleEngine(() => open);
    e.setRules([rule()]);
    expect(e.handleEvent(ev(10, 100, true), 0)).toEqual([]);
    open = true;
    e.handleEvent(ev(10, 100, false), 1);
    expect(e.handleEvent(ev(10, 100, true), 2)).toHaveLength(1);
    open = false;
    expect(e.tick(3)).toEqual([{ screenId: 1, display: null }]);
  });

  it('a rule drives every screen it targets, independently', () => {
    const e = new RuleEngine();
    e.setRules([
      rule({ id: 1, screenIds: [1, 2] }),
      rule({ id: 2, priority: 9, screenIds: [2], sources: [{ cameraId: 20, zoneId: null }] }),
    ]);
    e.handleEvent(ev(20, null, true), 0);
    const c = e.handleEvent(ev(10, 100, true), 1);
    expect(c).toEqual([{ screenId: 1, display: expect.objectContaining({ cameraIds: [10] }) }]);
    expect(e.getDisplay(2)?.cameraIds).toEqual([20]);
  });

  it('disabled rules never fire and reloading rules drops stale activations', () => {
    const e = new RuleEngine();
    e.setRules([rule({ enabled: false })]);
    expect(e.handleEvent(ev(10, 100, true), 0)).toEqual([]);
    e.setRules([rule()]);
    e.handleEvent(ev(10, 100, true), 0);
    expect(e.setRules([])).toEqual([{ screenId: 1, display: null }]);
  });
});
