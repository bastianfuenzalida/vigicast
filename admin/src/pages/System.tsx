import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, upload, type Camera, type Settings, type SystemStatus } from '../api';
import { applyBrandColors, useAuth } from '../auth';
import { useI18n } from '../i18n';
import {
  Badge,
  Button,
  Dot,
  Field,
  fmtAgo,
  fmtDate,
  Loading,
  PageHeader,
  Tabs,
  useAction,
  useData,
} from '../ui';
import { timeZones } from './Setup';
import { MqttAlert } from '../components/MqttAlert';
import { DiskAlert, StorageCard } from '../components/StorageCard';

type Tab = 'status' | 'frigate' | 'settings' | 'events' | 'audit';

export function SystemPage() {
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as Tab) || 'status';
  return (
    <>
      <PageHeader title={t('system.title')} />
      <Tabs
        tabs={(['status', 'frigate', 'settings', 'events', 'audit'] as Tab[]).map((id) => ({
          id,
          label: t(`system.tabs.${id}`),
        }))}
        value={tab}
        onChange={(v) => setParams({ tab: v })}
      />
      {tab === 'status' && <StatusTab />}
      {tab === 'frigate' && <FrigateTab />}
      {tab === 'settings' && <SettingsTab />}
      {tab === 'events' && <EventsTab />}
      {tab === 'audit' && <AuditTab />}
    </>
  );
}

function fmtUptime(s: number) {
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${d ? `${d}d ` : ''}${h}h ${m}m`;
}

function StatusTab() {
  const { t, lang } = useI18n();
  const st = useData<SystemStatus>('/api/system/status', 5000);
  if (!st.data) return <Loading />;
  const s = st.data;
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <div className="lg:col-span-2 -mb-6 empty:hidden">
        <MqttAlert status={s} />
        <DiskAlert storage={s.storage} />
      </div>
      <div className="card p-5">
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
          <dt className="text-slate-500">{t('system.version')}</dt>
          <dd className="font-mono">{s.version}</dd>
          <dt className="text-slate-500">{t('system.uptime')}</dt>
          <dd>{fmtUptime(s.uptimeS)}</dd>
          <dt className="text-slate-500">{t('system.installationId')}</dt>
          <dd className="font-mono text-xs break-all">{s.installationId}</dd>
          <dt className="text-slate-500">Frigate</dt>
          <dd className="flex items-center gap-2">
            <Dot ok={s.frigate.reachable} /> {s.frigate.version ?? t('dashboard.unreachable')}
          </dd>
          <dt className="text-slate-500">go2rtc</dt>
          <dd className="space-y-0.5 text-xs">
            <div className="flex items-center gap-2">
              <Dot ok={s.go2rtc.direct.ok} /> {t('system.go2rtcDirect')}:{' '}
              <code>{s.go2rtc.url}</code>{' '}
              {s.go2rtc.direct.ok
                ? 'OK'
                : (s.go2rtc.direct.error ?? `HTTP ${s.go2rtc.direct.status}`)}
            </div>
            <div className="flex items-center gap-2">
              <Dot ok={s.go2rtc.viaFrigate.ok} /> {t('system.go2rtcViaFrigate')}:{' '}
              {s.go2rtc.viaFrigate.ok
                ? 'OK'
                : (s.go2rtc.viaFrigate.error ?? `HTTP ${s.go2rtc.viaFrigate.status}`)}
            </div>
            <div className="text-slate-500">
              {t('system.go2rtcWs')}: <code>{s.go2rtc.wsEndpoint}</code>
            </div>
            {!s.go2rtc.direct.ok && s.go2rtc.viaFrigate.ok && !s.go2rtc.wsOverride && (
              <div className="rounded bg-amber-50 px-2 py-1 text-amber-800">
                {t('system.go2rtcHint')}
              </div>
            )}
          </dd>
          <dt className="text-slate-500">{t('system.license')}</dt>
          <dd>
            <Badge color={s.license.state === 'valid' ? 'green' : 'slate'}>
              {t(`system.licenseStates.${s.license.state}`)}
            </Badge>
            <div className="mt-1 text-xs text-slate-500">{t('system.licenseNotEnforced')}</div>
          </dd>
        </dl>
      </div>
      <div className="lg:col-span-2">
        <StorageCard storage={s.storage} onChanged={() => st.reload()} />
      </div>
      <div className="card p-5">
        <h3 className="mb-3 font-semibold">{t('system.triggers')}</h3>
        <table className="table">
          <tbody>
            {s.triggers.map((tr) => (
              <tr key={tr.id}>
                <td>
                  <Dot ok={tr.connected} />
                </td>
                <td className="font-medium">{tr.name}</td>
                <td className="text-slate-500">
                  {t('system.lastEvent')}: {fmtAgo(tr.lastEventAt, lang)}
                </td>
                <td className="text-xs text-red-600">{tr.error}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <h3 className="mt-5 mb-3 font-semibold">{t('system.cameraFps')}</h3>
        <table className="table">
          <tbody>
            {s.cameras.map((c) => (
              <tr key={c.id}>
                <td>
                  <Dot ok={!!c.fps} />
                </td>
                <td>{c.name}</td>
                <td className="text-right font-mono text-xs">
                  {c.fps ?? '—'} / {c.detectionFps ?? '—'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function FrigateTab() {
  const { t } = useI18n();
  const cfg = useData<{
    yaml: string | null;
    warnings: { cameraId: number; error: string }[];
    errors: { cameraId: number; error: string }[];
    notices: { cameraId: number; notice: string; from?: number; to?: number }[];
    dirty: boolean;
    drift: { modified: boolean };
    configVersion: string;
    apply: { state: string; message?: string; at?: number };
  }>('/api/frigate/config');
  const cameras = useData<Camera[]>('/api/cameras');
  const { busy, run } = useAction();
  const probe = useAction();
  const applying = cfg.data?.apply.state === 'applying';
  const camName = (id: number) => cameras.data?.find((c) => c.id === id)?.name ?? `#${id}`;

  const probeMissing = async () => {
    const r = await probe.run(() =>
      api.post<{ results: { cameraId: number; ok: boolean; error?: string }[] }>(
        '/api/cameras/probe-missing',
      ),
    );
    if (r) {
      cfg.reload();
      cameras.reload();
    }
  };

  // poll while an apply is running
  useEffect(() => {
    if (!applying) return;
    const id = setInterval(() => cfg.reload(), 2000);
    return () => clearInterval(id);
  }, [applying, cfg]);

  const apply = async () => {
    await run(() => api.post('/api/frigate/apply'));
    cfg.reload();
  };

  if (!cfg.data) return <Loading />;
  const st = cfg.data.apply.state;
  const blocked = cfg.data.errors.length > 0;
  const modifiedByFrigate =
    cfg.data.drift.modified || cfg.data.apply.message?.startsWith('config_modified_by_frigate');
  return (
    <div className="space-y-4">
      {modifiedByFrigate && (
        <div className="rounded-lg border border-red-300 bg-red-50 p-4 text-sm text-red-800">
          <div className="font-semibold">⚠ {t('system.configModified')}</div>
          <p className="mt-1">{t('system.configModifiedHint', { v: cfg.data.configVersion })}</p>
        </div>
      )}
      {blocked && (
        <div className="rounded-lg border border-red-300 bg-red-50 p-4 text-sm text-red-800">
          <div className="font-semibold">{t('system.blocking')}</div>
          <ul className="mt-1 list-disc pl-5">
            {cfg.data.errors.map((e) => (
              <li key={`${e.cameraId}-${e.error}`}>
                {camName(e.cameraId)}: {t(`errors.${e.error}`)}
              </li>
            ))}
          </ul>
          <Button className="mt-3" size="sm" loading={probe.busy} onClick={probeMissing}>
            {t('system.probeMissing')}
          </Button>
        </div>
      )}
      <div className="card flex flex-wrap items-center gap-4 p-5">
        <div className="flex-1">
          <div className="flex items-center gap-2 font-semibold">
            {cfg.data.dirty ? (
              <Badge color="amber">{t('system.dirty')}</Badge>
            ) : (
              <Badge color="green">{t('system.upToDate')}</Badge>
            )}
            {st !== 'idle' && (
              <Badge color={st === 'applied' ? 'green' : st === 'applying' ? 'blue' : 'red'}>
                {t(`system.applyStates.${st}`)}
              </Badge>
            )}
          </div>
          <p className="mt-1 text-xs text-slate-500">{t('system.applyHint')}</p>
          {cfg.data.apply.message && st !== 'applied' && !modifiedByFrigate && (
            <p className="mt-1 text-sm text-red-700">{cfg.data.apply.message}</p>
          )}
        </div>
        <Button variant="primary" loading={busy || applying} disabled={blocked} onClick={apply}>
          {t('system.apply')}
        </Button>
      </div>
      {cfg.data.warnings.length > 0 && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
          <div className="font-semibold">{t('system.warnings')}</div>
          <ul className="mt-1 list-disc pl-5">
            {cfg.data.warnings.map((w) => (
              <li key={w.cameraId}>
                {cameras.data?.find((c) => c.id === w.cameraId)?.name ?? `#${w.cameraId}`}:{' '}
                {t(`errors.${w.error}`)}
              </li>
            ))}
          </ul>
        </div>
      )}
      {cfg.data.notices.length > 0 && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
          <div className="font-semibold">{t('system.notices')}</div>
          <ul className="mt-1 list-disc pl-5">
            {cfg.data.notices.map((n) => (
              <li key={`${n.cameraId}-${n.notice}`}>
                {camName(n.cameraId)}:{' '}
                {t(`system.${n.notice}`, { from: n.from ?? '', to: n.to ?? '' })}
              </li>
            ))}
          </ul>
        </div>
      )}
      <DetectorCard onSaved={() => cfg.reload()} />
      <div className="card p-5">
        <h3 className="font-semibold">{t('system.frigateConfig')}</h3>
        <p className="mb-3 text-xs text-slate-500">{t('system.frigateConfigHint')}</p>
        <pre className="max-h-[60vh] overflow-auto rounded-lg bg-slate-900 p-4 text-xs leading-relaxed text-emerald-200">
          {cfg.data.yaml ?? `# ${t('system.blocking')}`}
        </pre>
      </div>
    </div>
  );
}

function DetectorCard({ onSaved }: { onSaved: () => void }) {
  const { t } = useI18n();
  const s = useData<Settings>('/api/settings');
  const { busy, run } = useAction();
  const [d, setD] = useState<Settings['detector'] | null>(null);
  useEffect(() => {
    if (s.data) setD(s.data.detector);
  }, [s.data]);
  if (!d) return null;
  const save = async () => {
    await run(() => api.put('/api/settings', { detector: d }), t('common.saved'));
    onSaved();
  };
  return (
    <div className="card p-5">
      <h3 className="mb-3 font-semibold">{t('system.detector')}</h3>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label={t('system.detector')}>
          <select
            className="input"
            value={d.type}
            onChange={(e) => setD({ ...d, type: e.target.value })}
          >
            {['cpu', 'openvino_cpu', 'openvino_gpu', 'coral_usb', 'coral_pci'].map((x) => (
              <option key={x} value={x}>
                {t(`system.detectorTypes.${x}`)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('system.hwaccel')}>
          <select
            className="input"
            value={d.hwaccel}
            onChange={(e) => setD({ ...d, hwaccel: e.target.value })}
          >
            {['none', 'vaapi', 'qsv', 'rpi'].map((x) => (
              <option key={x} value={x}>
                {t(`system.hwaccelTypes.${x}`)}
              </option>
            ))}
          </select>
        </Field>
        {d.type === 'cpu' && (
          <Field label={t('system.cpuThreads')}>
            <input
              type="number"
              min={1}
              max={16}
              className="input"
              value={d.cpuThreads}
              onChange={(e) => setD({ ...d, cpuThreads: Number(e.target.value) })}
            />
          </Field>
        )}
      </div>
      <div className="mt-4 flex items-center justify-between">
        <p className="text-xs text-slate-500">{t('system.detectorNote')}</p>
        <Button variant="primary" size="sm" loading={busy} onClick={save}>
          {t('common.save')}
        </Button>
      </div>
    </div>
  );
}

function SettingsTab() {
  const { t, setLang } = useI18n();
  const { refresh, info } = useAuth();
  const s = useData<Settings>('/api/settings');
  const { busy, run } = useAction();
  const [f, setF] = useState<Settings | null>(null);
  const [license, setLicense] = useState('');
  const logoInput = useRef<HTMLInputElement>(null);
  const zones = timeZones();
  useEffect(() => {
    if (s.data) setF(s.data);
  }, [s.data]);
  if (!f) return <Loading />;

  const save = async () => {
    const ok = await run(
      () =>
        api.put('/api/settings', {
          siteName: f.siteName,
          timezone: f.timezone,
          language: f.language,
          branding: {
            productName: f.branding.productName,
            primaryColor: f.branding.primaryColor,
            accentColor: f.branding.accentColor,
          },
          retentionDays: f.retentionDays,
          snapshotRetentionDays: f.snapshotRetentionDays,
          maxContentGb: f.maxContentGb,
          maxUploadMb: f.maxUploadMb,
          defaultImageSeconds: f.defaultImageSeconds,
          ...(license ? { licenseKey: license } : {}),
        }),
      t('common.saved'),
    );
    if (ok) {
      setLang(f.language);
      setLicense('');
      await refresh();
    }
  };

  const uploadLogo = async (file: File) => {
    await run(() => upload('/api/settings/logo', file).promise, t('common.saved'));
    await refresh();
  };
  const removeLogo = async () => {
    await run(() => api.del('/api/settings/logo'), t('common.saved'));
    await refresh();
  };

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <div className="card space-y-4 p-5">
        <h3 className="font-semibold">{t('system.general')}</h3>
        <Field label={t('setup.siteName')}>
          <input
            className="input"
            value={f.siteName}
            onChange={(e) => setF({ ...f, siteName: e.target.value })}
          />
        </Field>
        <Field label={t('setup.timezone')}>
          <select
            className="input"
            value={f.timezone}
            onChange={(e) => setF({ ...f, timezone: e.target.value })}
          >
            {zones.map((z) => (
              <option key={z}>{z}</option>
            ))}
          </select>
        </Field>
        <Field label={t('setup.language')}>
          <select
            className="input"
            value={f.language}
            onChange={(e) => setF({ ...f, language: e.target.value as 'es' | 'en' })}
          >
            <option value="es">Español</option>
            <option value="en">English</option>
          </select>
        </Field>
        <div className="grid grid-cols-3 gap-3">
          <Field label={t('system.retentionDays')}>
            <input
              type="number"
              className="input"
              value={f.retentionDays}
              onChange={(e) => setF({ ...f, retentionDays: Number(e.target.value) })}
            />
          </Field>
          <Field label={t('system.snapshotRetentionDays')}>
            <input
              type="number"
              min={0.25}
              step={0.25}
              className="input"
              value={f.snapshotRetentionDays}
              onChange={(e) => setF({ ...f, snapshotRetentionDays: Number(e.target.value) })}
            />
          </Field>
          <Field label={t('system.maxContentGb')} hint={t('system.maxContentGbHint')}>
            <input
              type="number"
              min={0}
              className="input"
              value={f.maxContentGb}
              onChange={(e) => setF({ ...f, maxContentGb: Number(e.target.value) })}
            />
          </Field>
          <Field label={t('system.maxUploadMb')}>
            <input
              type="number"
              className="input"
              value={f.maxUploadMb}
              onChange={(e) => setF({ ...f, maxUploadMb: Number(e.target.value) })}
            />
          </Field>
          <Field label={t('system.defaultImageSeconds')}>
            <input
              type="number"
              className="input"
              value={f.defaultImageSeconds}
              onChange={(e) => setF({ ...f, defaultImageSeconds: Number(e.target.value) })}
            />
          </Field>
        </div>
        <Field label={t('system.licenseKey')} hint={t('system.licenseNotEnforced')}>
          <input
            className="input font-mono text-xs"
            placeholder={f.license.key ?? ''}
            value={license}
            onChange={(e) => setLicense(e.target.value)}
          />
        </Field>
      </div>
      <div className="card space-y-4 p-5">
        <h3 className="font-semibold">{t('system.branding')}</h3>
        <Field label={t('setup.productName')}>
          <input
            className="input"
            value={f.branding.productName}
            onChange={(e) =>
              setF({ ...f, branding: { ...f.branding, productName: e.target.value } })
            }
          />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('setup.primaryColor')}>
            <input
              type="color"
              className="h-10 w-full rounded border border-slate-300"
              value={f.branding.primaryColor}
              onChange={(e) => {
                setF({ ...f, branding: { ...f.branding, primaryColor: e.target.value } });
                applyBrandColors(e.target.value, f.branding.accentColor);
              }}
            />
          </Field>
          <Field label={t('setup.accentColor')}>
            <input
              type="color"
              className="h-10 w-full rounded border border-slate-300"
              value={f.branding.accentColor}
              onChange={(e) => {
                setF({ ...f, branding: { ...f.branding, accentColor: e.target.value } });
                applyBrandColors(f.branding.primaryColor, e.target.value);
              }}
            />
          </Field>
        </div>
        <Field label={t('system.logo')}>
          <div className="flex items-center gap-3">
            <div className="flex h-16 w-28 items-center justify-center rounded border border-slate-200 bg-slate-50">
              {info?.logoUrl ? (
                <img src={info.logoUrl} alt="" className="max-h-14 max-w-24 object-contain" />
              ) : (
                <span className="text-xs text-slate-400">—</span>
              )}
            </div>
            <input
              ref={logoInput}
              type="file"
              accept="image/png,image/jpeg,image/svg+xml,image/webp"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void uploadLogo(file);
                e.target.value = '';
              }}
            />
            <Button size="sm" onClick={() => logoInput.current?.click()}>
              {t('system.uploadLogo')}
            </Button>
            {info?.logoUrl && (
              <Button size="sm" variant="ghost" onClick={removeLogo}>
                {t('system.removeLogo')}
              </Button>
            )}
          </div>
        </Field>
        <div
          className="rounded-lg p-4 text-white"
          style={{
            background: f.branding.primaryColor,
            borderTop: `4px solid ${f.branding.accentColor}`,
          }}
        >
          📹 {f.branding.productName} — {f.siteName}
        </div>
      </div>
      <div className="lg:col-span-2">
        <Button variant="primary" loading={busy} onClick={save}>
          {t('common.save')}
        </Button>
      </div>
    </div>
  );
}

interface EventRow {
  id: number;
  ts: number;
  cameraId: number | null;
  zoneId: number | null;
  source: string;
  label: string | null;
}

function EventsTab() {
  const { t, lang } = useI18n();
  const ev = useData<EventRow[]>('/api/system/events?limit=200', 10000);
  const cameras = useData<Camera[]>('/api/cameras');
  if (!ev.data) return <Loading />;
  return (
    <div className="card overflow-x-auto">
      <table className="table">
        <thead>
          <tr>
            {(['ts', 'camera', 'zone', 'source', 'label'] as const).map((k) => (
              <th key={k}>{t(`system.eventsCols.${k}`)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {ev.data.map((e) => (
            <tr key={e.id}>
              <td className="whitespace-nowrap text-slate-500">{fmtDate(e.ts, lang)}</td>
              <td>{cameras.data?.find((c) => c.id === e.cameraId)?.name ?? `#${e.cameraId}`}</td>
              <td>{e.zoneId ? `zone${e.zoneId}` : t('system.wholeFrame')}</td>
              <td>
                <Badge color={e.source === 'manual' ? 'blue' : 'green'}>{e.source}</Badge>
              </td>
              <td>{e.label ? t(`zones.labels.${e.label}`) : ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function AuditTab() {
  const { t, lang } = useI18n();
  const a = useData<{
    rows: {
      id: number;
      ts: number;
      username: string | null;
      action: string;
      entity: string;
      entityId: string | null;
      ip: string | null;
      details: unknown;
    }[];
  }>('/api/system/audit?limit=200');
  if (!a.data) return <Loading />;
  return (
    <div className="card overflow-x-auto">
      <table className="table">
        <thead>
          <tr>
            {(['ts', 'user', 'action', 'entity', 'ip'] as const).map((k) => (
              <th key={k}>{t(`system.auditCols.${k}`)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {a.data.rows.map((r) => (
            <tr key={r.id} title={r.details ? JSON.stringify(r.details) : ''}>
              <td className="whitespace-nowrap text-slate-500">{fmtDate(r.ts, lang)}</td>
              <td>{r.username ?? '—'}</td>
              <td>
                <Badge>{r.action}</Badge>
              </td>
              <td>
                {r.entity}
                {r.entityId ? ` #${r.entityId}` : ''}
              </td>
              <td className="font-mono text-xs text-slate-500">{r.ip}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
