import { api, type StorageInfo } from '../api';
import { useAuth } from '../auth';
import { useI18n } from '../i18n';
import { Button, fmtAgo, fmtBytes, useAction, useFeedback } from '../ui';

const LEVEL_STYLE = {
  ok: { bar: 'bg-emerald-500', box: '' },
  warn: { bar: 'bg-amber-500', box: 'border-amber-400 bg-amber-50' },
  critical: { bar: 'bg-red-600', box: 'border-red-500 bg-red-50' },
} as const;

/** Disk alert banner (yellow < 20 % free, red < 10 %). Renders nothing when OK. */
export function DiskAlert({ storage }: { storage: StorageInfo | null | undefined }) {
  const { t } = useI18n();
  const d = storage?.disk;
  if (!d || d.level === 'ok') return null;
  const pct = Math.round((d.freeBytes / d.totalBytes) * 100);
  return (
    <div
      role="alert"
      className={`mb-6 rounded-lg border-2 px-4 py-3 text-sm ${
        d.level === 'critical'
          ? 'border-red-500 bg-red-50 text-red-800'
          : 'border-amber-400 bg-amber-50 text-amber-900'
      }`}
    >
      <div className="font-semibold">
        ⚠{' '}
        {t(d.level === 'critical' ? 'system.diskCritical' : 'system.diskWarn', {
          pct,
          free: fmtBytes(d.freeBytes),
        })}
      </div>
      <div className="mt-1">{t('system.diskHint')}</div>
    </div>
  );
}

/** Disk usage bar + uploaded content + Frigate snapshots + detections, with snapshot cleanup. */
export function StorageCard({
  storage,
  onChanged,
}: {
  storage: StorageInfo;
  onChanged: () => void;
}) {
  const { t, lang } = useI18n();
  const { isAdmin } = useAuth();
  const { confirm, toast } = useFeedback();
  const { busy, run } = useAction();
  const d = storage.disk;
  const usedPct = d ? Math.round(((d.totalBytes - d.freeBytes) / d.totalBytes) * 100) : 0;
  const style = LEVEL_STYLE[d?.level ?? 'ok'];
  const c = storage.content;
  const contentPct = c.limitBytes
    ? Math.min(100, Math.round((c.bytes / c.limitBytes) * 100))
    : null;
  const snap = storage.snapshots;

  const cleanup = async () => {
    const days = snap?.retentionDays ?? 3;
    if (!(await confirm(t('system.snapshotsCleanupConfirm', { days })))) return;
    const r = await run(() =>
      api.post<{ deleted: number; failed: number; remaining: boolean }>(
        '/api/system/snapshots/cleanup',
        {},
      ),
    );
    if (r) {
      toast(
        t('system.snapshotsCleaned', { n: r.deleted }) + (r.failed ? ` · ${r.failed} ✗` : ''),
        r.failed ? 'error' : 'ok',
      );
      onChanged();
    }
  };

  return (
    <div className={`card p-5 ${style.box}`}>
      <h3 className="mb-3 font-semibold">{t('system.storage')}</h3>
      {d ? (
        <>
          <div className="flex justify-between text-sm">
            <span>{t('system.diskUsed', { pct: usedPct })}</span>
            <span className="text-slate-500">
              {fmtBytes(d.freeBytes)} {t('system.free')} / {fmtBytes(d.totalBytes)}
            </span>
          </div>
          <div className="mt-1 h-2.5 overflow-hidden rounded bg-slate-200">
            <div className={`h-full ${style.bar}`} style={{ width: `${usedPct}%` }} />
          </div>
        </>
      ) : (
        <p className="text-sm text-slate-500">—</p>
      )}

      <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
        <dt className="text-slate-500">{t('system.contentSize')}</dt>
        <dd>
          {fmtBytes(c.bytes)} · {c.files} {t('system.files')}
          {c.limitBytes ? (
            <span
              className={
                contentPct !== null && contentPct >= 90 ? 'text-red-700' : 'text-slate-500'
              }
            >
              {' '}
              ({contentPct} % {t('system.ofLimit', { limit: fmtBytes(c.limitBytes) })})
            </span>
          ) : (
            <span className="text-slate-500"> ({t('system.noLimit')})</span>
          )}
        </dd>

        <dt className="text-slate-500">{t('system.snapshotsSize')}</dt>
        <dd>
          {snap ? (
            <>
              {fmtBytes(snap.bytes)} · {snap.files} {t('system.files')}
              <div className="text-xs text-slate-500">
                {t('system.retention', { days: snap.retentionDays })}
                {snap.oldest ? ` · ${t('system.oldest')}: ${fmtAgo(snap.oldest, lang)}` : ''}
              </div>
            </>
          ) : (
            <span className="text-slate-500">{t('system.snapshotsNotMounted')}</span>
          )}
        </dd>

        <dt className="text-slate-500">{t('system.detectionLog')}</dt>
        <dd>
          {storage.detections.rows} {t('system.rows')}
          <div className="text-xs text-slate-500">
            {t('system.retention', { days: storage.detections.retentionDays })}
            {storage.detections.oldest
              ? ` · ${t('system.oldest')}: ${fmtAgo(storage.detections.oldest, lang)}`
              : ''}
          </div>
        </dd>
      </dl>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        {isAdmin && (
          <Button size="sm" loading={busy} onClick={cleanup}>
            🧹 {t('system.snapshotsCleanup')}
          </Button>
        )}
        <span className="text-xs text-slate-400">
          {t('system.measured')} {fmtAgo(storage.at, lang)}
        </span>
      </div>
    </div>
  );
}
