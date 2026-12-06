import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type Camera, type SystemStatus } from '../api';
import { useAuth } from '../auth';
import { MqttAlert } from '../components/MqttAlert';
import { DiskAlert } from '../components/StorageCard';
import { useI18n } from '../i18n';
import {
  Badge,
  Button,
  Dot,
  fmtAgo,
  fmtBytes,
  Loading,
  PageHeader,
  useAction,
  useData,
} from '../ui';

interface EventRow {
  id: number;
  ts: number;
  cameraId: number | null;
  zoneId: number | null;
  source: string;
  label: string | null;
}

export function DashboardPage() {
  const { t, list, lang } = useI18n();
  const { isAdmin } = useAuth();
  const status = useData<SystemStatus>('/api/system/status', 5000);
  const cameras = useData<Camera[]>('/api/cameras');
  const events = useData<EventRow[]>('/api/system/events?limit=12', 5000);
  const { busy, run } = useAction();
  const [cam, setCam] = useState<number | ''>('');

  if (!status.data) return <Loading />;
  const s = status.data;
  const mqtt = s.triggers.find((x) => x.type === 'frigate');
  const camName = (id: number | null) => cameras.data?.find((c) => c.id === id)?.name ?? `#${id}`;

  const fire = async () => {
    if (!cam) return;
    const r = await run(() =>
      api.post<{ matchingRules: number }>('/api/triggers/manual', {
        cameraId: cam,
        durationSeconds: 10,
      }),
    );
    if (r) status.reload();
  };

  const tiles = [
    {
      label: t('dashboard.frigate'),
      ok: s.frigate.reachable,
      value: s.frigate.reachable
        ? `${t('dashboard.reachable')} · ${s.frigate.version}`
        : t('dashboard.unreachable'),
    },
    {
      label: t('dashboard.mqtt'),
      ok: !!mqtt?.connected,
      value: mqtt?.connected ? t('dashboard.connected') : t('dashboard.disconnected'),
    },
    {
      label: t('dashboard.screensOnline'),
      ok: s.screens.online > 0,
      value: String(s.screens.online),
    },
    {
      label: t('dashboard.cameras'),
      ok: s.cameras.some((c) => c.fps),
      value: `${s.cameras.filter((c) => c.enabled).length}`,
    },
    {
      label: t('dashboard.disk'),
      ok: !s.disk || s.disk.level !== 'critical',
      value: s.disk ? `${fmtBytes(s.disk.freeBytes)} / ${fmtBytes(s.disk.totalBytes)}` : '—',
    },
  ];

  return (
    <>
      <PageHeader title={t('dashboard.title')} />
      <MqttAlert status={s} />
      <DiskAlert storage={s.storage} />
      {isAdmin && (s.frigate.blockingErrors > 0 || s.frigate.configModified) && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800">
          ⚠ {s.frigate.configModified ? t('system.configModified') : t('system.blocking')}
          <Link to="/system?tab=frigate">
            <Button size="sm">{t('nav.system')} → Frigate</Button>
          </Link>
        </div>
      )}
      {isAdmin && s.frigate.dirty && (
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          {t('dashboard.pendingChanges')}
          <Link to="/system?tab=frigate">
            <Button size="sm" variant="primary">
              {t('dashboard.applyNow')}
            </Button>
          </Link>
        </div>
      )}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        {tiles.map((x) => (
          <div key={x.label} className="card p-4">
            <div className="flex items-center gap-2 text-xs font-medium text-slate-500 uppercase">
              <Dot ok={x.ok} /> {x.label}
            </div>
            <div className="mt-2 truncate text-lg font-semibold">{x.value}</div>
          </div>
        ))}
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-3">
        <div className="card p-5 lg:col-span-2">
          <h2 className="mb-3 font-semibold">{t('dashboard.recentEvents')}</h2>
          {!events.data?.length ? (
            <p className="text-sm text-slate-500">{t('dashboard.noEvents')}</p>
          ) : (
            <table className="table">
              <tbody>
                {events.data.map((e) => (
                  <tr key={e.id}>
                    <td className="text-slate-500">{fmtAgo(e.ts, lang)}</td>
                    <td className="font-medium">{camName(e.cameraId)}</td>
                    <td>{e.zoneId ? `zone${e.zoneId}` : t('system.wholeFrame')}</td>
                    <td>
                      <Badge color={e.source === 'manual' ? 'blue' : 'green'}>{e.source}</Badge>
                    </td>
                    <td>{e.label ? t(`zones.labels.${e.label}`) : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <div className="space-y-6">
          <div className="card p-5">
            <h2 className="font-semibold">{t('dashboard.quickTest')}</h2>
            <p className="mt-1 mb-3 text-xs text-slate-500">{t('dashboard.quickTestHint')}</p>
            <div className="flex gap-2">
              <select
                className="input"
                value={cam}
                onChange={(e) => setCam(e.target.value ? Number(e.target.value) : '')}
              >
                <option value="">—</option>
                {cameras.data?.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <Button variant="primary" disabled={!cam} loading={busy} onClick={fire}>
                ▶
              </Button>
            </div>
          </div>
          {isAdmin && (
            <div className="card p-5">
              <h2 className="mb-3 font-semibold">{t('dashboard.gettingStarted')}</h2>
              <ol className="list-decimal space-y-1.5 pl-5 text-sm text-slate-600">
                {list('dashboard.steps').map((x) => (
                  <li key={x}>{x}</li>
                ))}
              </ol>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
