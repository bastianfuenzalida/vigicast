import { describe, expect, it } from 'vitest';
import { MqttHealthMonitor } from '../src/system/mqtt-health.js';

describe('MqttHealthMonitor', () => {
  it('alerta tras 60 s sin conexión desde el arranque (nunca conectó) y una sola vez', () => {
    const m = new MqttHealthMonitor(0);
    expect(m.check(5_000, false).transition).toBeNull();
    expect(m.check(59_999, false).transition).toBeNull();
    expect(m.state().alert).toBe(false);
    expect(m.check(60_000, false)).toEqual({ transition: 'down', downForMs: 60_000 });
    expect(m.check(65_000, false).transition).toBeNull(); // no repeated audit entries
    expect(m.state()).toMatchObject({ connected: false, downSince: 0, alert: true });
  });

  it('un corte breve (< 60 s) no alerta ni registra restauración', () => {
    const m = new MqttHealthMonitor(0);
    m.check(1_000, true);
    m.check(10_000, false);
    expect(m.check(50_000, false).transition).toBeNull();
    expect(m.check(55_000, true)).toEqual({ transition: null, downForMs: 45_000 });
    expect(m.state()).toMatchObject({ connected: true, downSince: null, alert: false });
  });

  it('registra la restauración con la duración del corte y vuelve a contar desde cero', () => {
    const m = new MqttHealthMonitor(0);
    m.check(1_000, true);
    m.check(100_000, false);
    expect(m.check(170_000, false).transition).toBe('down');
    expect(m.check(200_000, true)).toEqual({ transition: 'restored', downForMs: 100_000 });
    m.check(300_000, false);
    expect(m.check(330_000, false).transition).toBeNull();
    expect(m.check(360_000, false).transition).toBe('down');
  });
});
