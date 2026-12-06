import type { SystemStatus } from '../api';
import { useI18n } from '../i18n';
import { fmtDate } from '../ui';

/** Red banner when core has been disconnected from MQTT for longer than the threshold (60 s). */
export function MqttAlert({ status }: { status: SystemStatus }) {
  const { t, lang } = useI18n();
  const m = status.mqtt;
  if (!m?.alert) return null;
  const min = m.downSince ? Math.max(1, Math.round((Date.now() - m.downSince) / 60_000)) : null;
  return (
    <div
      role="alert"
      className="mb-6 rounded-lg border-2 border-red-500 bg-red-50 px-4 py-3 text-red-800"
    >
      <div className="font-semibold">⚠ {t('system.mqttDown')}</div>
      <div className="mt-1 text-sm">
        {t('system.mqttDownHint', { since: fmtDate(m.downSince, lang), min: min ?? '?' })}
        {m.error ? ` (${m.error})` : ''}
      </div>
    </div>
  );
}
