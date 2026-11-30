import { useEffect, useState } from 'react';
import { api, type Camera, type Rule, type Screen, type Zone } from '../api';
import { FitPreview } from '../components/FitPreview';
import { ScheduleEditor } from '../components/ScheduleEditor';
import { useI18n } from '../i18n';
import {
  Badge,
  Button,
  Empty,
  Field,
  Loading,
  Modal,
  PageHeader,
  Toggle,
  useAction,
  useData,
  useFeedback,
} from '../ui';

type Form = Omit<Rule, 'id'> & { id?: number };

export function RulesPage() {
  const { t } = useI18n();
  const { confirm, toast } = useFeedback();
  const rules = useData<Rule[]>('/api/rules');
  const cameras = useData<Camera[]>('/api/cameras');
  const screens = useData<Screen[]>('/api/screens');
  const { run } = useAction();
  const [form, setForm] = useState<Form | null>(null);

  const camName = (id: number) => cameras.data?.find((c) => c.id === id)?.name ?? `#${id}`;
  const scrName = (id: number) => screens.data?.find((s) => s.id === id)?.name ?? `#${id}`;

  const blank = (): Form => ({
    name: '',
    enabled: true,
    mode: 'pip',
    pipPosition: 'br',
    pipSize: 35,
    dwellSeconds: 8,
    cooldownSeconds: 0,
    priority: 0,
    schedule: null,
    bannerText: t('rules.bannerDefault'),
    sound: 'none',
    pauseAds: false,
    prewarm: true,
    maxShowSeconds: 300,
    viewMode: 'live',
    fitMode: 'cover',
    sources: cameras.data?.[0] ? [{ cameraId: cameras.data[0].id, zoneId: null }] : [],
    screenIds: screens.data?.map((s) => s.id) ?? [],
  });

  const remove = async (r: Rule) => {
    if (!(await confirm(t('common.confirmDelete', { name: r.name })))) return;
    await run(() => api.del(`/api/rules/${r.id}`), t('common.deleted'));
    rules.reload();
  };
  const toggle = async (r: Rule) => {
    await run(() => api.put(`/api/rules/${r.id}`, { ...r, enabled: !r.enabled }));
    rules.reload();
  };
  const test = async (r: Rule) => {
    const cam = r.sources[0]?.cameraId;
    if (!cam) return;
    const ok = await run(() =>
      api.post('/api/triggers/manual', { cameraId: cam, durationSeconds: 5 }),
    );
    if (ok) toast(t('cameras.manualFired', { n: 1 }));
  };

  return (
    <>
      <PageHeader
        title={t('rules.title')}
        subtitle={t('rules.subtitle')}
        actions={
          <Button
            variant="primary"
            disabled={!cameras.data?.length || !screens.data?.length}
            onClick={() => setForm(blank())}
          >
            + {t('rules.add')}
          </Button>
        }
      />
      {!screens.loading && !screens.data?.length && (
        <p className="mb-4 text-sm text-amber-700">{t('rules.noScreens')}</p>
      )}
      {!cameras.loading && !cameras.data?.length && (
        <p className="mb-4 text-sm text-amber-700">{t('rules.noCameras')}</p>
      )}
      {rules.loading ? (
        <Loading />
      ) : !rules.data?.length ? (
        <Empty>{t('rules.subtitle')}</Empty>
      ) : (
        <div className="space-y-3">
          {rules.data.map((r) => (
            <div
              key={r.id}
              className={`card flex flex-wrap items-center gap-4 p-4 ${r.enabled ? '' : 'opacity-60'}`}
            >
              <Toggle checked={r.enabled} onChange={() => toggle(r)} label="" />
              <div className="min-w-0 flex-1">
                <div className="font-semibold">{r.name}</div>
                <div className="mt-1 text-sm text-slate-600">
                  {t('rules.summary', {
                    cams: [...new Set(r.sources.map((s) => camName(s.cameraId)))].join(', '),
                    screens: r.screenIds.map(scrName).join(', '),
                  })}
                </div>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  <Badge color="blue">{t(`rules.modes.${r.mode}`)}</Badge>
                  {r.viewMode === 'annotated' && (
                    <Badge color="amber">▣ {t('rules.viewModes.annotated')}</Badge>
                  )}
                  <Badge>⏱ {r.dwellSeconds}s</Badge>
                  {r.cooldownSeconds > 0 && <Badge>❄ {r.cooldownSeconds}s</Badge>}
                  {r.priority !== 0 && <Badge color="amber">↑ {r.priority}</Badge>}
                  {r.schedule?.length ? <Badge>🗓</Badge> : null}
                  {r.pauseAds && <Badge>⏸</Badge>}
                </div>
              </div>
              <div className="flex gap-1.5">
                <Button size="sm" onClick={() => test(r)}>
                  ▶ {t('common.test')}
                </Button>
                <Button size="sm" onClick={() => setForm({ ...r })}>
                  {t('common.edit')}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => remove(r)}>
                  🗑
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
      {form && (
        <RuleForm
          initial={form}
          cameras={cameras.data ?? []}
          screens={screens.data ?? []}
          onClose={() => setForm(null)}
          onSaved={() => {
            setForm(null);
            rules.reload();
          }}
        />
      )}
    </>
  );
}

function RuleForm({
  initial,
  cameras,
  screens,
  onClose,
  onSaved,
}: {
  initial: Form;
  cameras: Camera[];
  screens: Screen[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const { busy, run } = useAction();
  const [f, setF] = useState<Form>(initial);
  const [zones, setZones] = useState<Record<number, Zone[]>>({});
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((p) => ({ ...p, [k]: v }));

  const camKey = [...new Set(f.sources.map((s) => s.cameraId))].sort().join(',');
  useEffect(() => {
    for (const camId of camKey.split(',').filter(Boolean).map(Number)) {
      if (zones[camId]) continue;
      api
        .get<Zone[]>(`/api/cameras/${camId}/zones`)
        .then((z) => setZones((m) => ({ ...m, [camId]: z })))
        .catch(() => undefined);
    }
  }, [camKey]); // zones intentionally omitted: it is a cache filled by this effect

  const save = async () => {
    const { id, ...body } = f;
    const r = await run(
      () => (id ? api.put(`/api/rules/${id}`, body) : api.post('/api/rules', body)),
      t('common.saved'),
    );
    if (r) onSaved();
  };

  const previewCam = cameras.find((c) => c.id === f.sources[0]?.cameraId);
  const camSize = (w?: number | null, h?: number | null) => (w && h ? { w, h } : null);
  const known =
    previewCam &&
    (f.viewMode === 'annotated'
      ? camSize(previewCam.detectWidth, previewCam.detectHeight)
      : (camSize(previewCam.viewWidth, previewCam.viewHeight) ??
        camSize(previewCam.detectWidth, previewCam.detectHeight)));
  const previewSize = known ? { ...known, known: true } : { w: 704, h: 480, known: false };
  const previewCamName = previewCam?.name ?? '';

  const valid = f.name.trim() && f.sources.length > 0 && f.screenIds.length > 0;

  return (
    <Modal
      open
      wide
      title={f.id ? t('rules.edit') : t('rules.add')}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" loading={busy} disabled={!valid} onClick={save}>
            {t('common.save')}
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <Field label={t('common.name')}>
          <input
            className="input"
            value={f.name}
            onChange={(e) => set('name', e.target.value)}
            placeholder="Entrada → TV Caja"
          />
        </Field>

        <Field label={t('rules.sources')}>
          <div className="space-y-2">
            {f.sources.map((s, i) => (
              <div key={i} className="flex gap-2">
                <select
                  className="input"
                  value={s.cameraId}
                  onChange={(e) =>
                    set(
                      'sources',
                      f.sources.map((x, k) =>
                        k === i ? { cameraId: Number(e.target.value), zoneId: null } : x,
                      ),
                    )
                  }
                >
                  {cameras.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
                <select
                  className="input"
                  value={s.zoneId ?? ''}
                  onChange={(e) =>
                    set(
                      'sources',
                      f.sources.map((x, k) =>
                        k === i
                          ? { ...x, zoneId: e.target.value ? Number(e.target.value) : null }
                          : x,
                      ),
                    )
                  }
                >
                  <option value="">{t('rules.anyZone')}</option>
                  {(zones[s.cameraId] ?? []).map((z) => (
                    <option key={z.id} value={z.id}>
                      {z.name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="px-2 text-slate-400 hover:text-red-600"
                  onClick={() =>
                    set(
                      'sources',
                      f.sources.filter((_, k) => k !== i),
                    )
                  }
                >
                  ✕
                </button>
              </div>
            ))}
            <Button
              size="sm"
              type="button"
              onClick={() =>
                cameras[0] &&
                set('sources', [...f.sources, { cameraId: cameras[0].id, zoneId: null }])
              }
            >
              + {t('rules.addSource')}
            </Button>
          </div>
        </Field>

        <Field label={t('rules.screens')}>
          <div className="flex flex-wrap gap-3">
            {screens.map((s) => (
              <label key={s.id} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={f.screenIds.includes(s.id)}
                  onChange={(e) =>
                    set(
                      'screenIds',
                      e.target.checked
                        ? [...f.screenIds, s.id]
                        : f.screenIds.filter((x) => x !== s.id),
                    )
                  }
                />
                {s.name}
              </label>
            ))}
          </div>
        </Field>

        <div className="grid gap-4 sm:grid-cols-3">
          <Field label={t('rules.mode')}>
            <select
              className="input"
              value={f.mode}
              onChange={(e) => set('mode', e.target.value as Form['mode'])}
            >
              {(['full', 'pip', 'split'] as const).map((m) => (
                <option key={m} value={m}>
                  {t(`rules.modes.${m}`)}
                </option>
              ))}
            </select>
          </Field>
          {f.mode === 'pip' && (
            <>
              <Field label={t('rules.pipPosition')}>
                <select
                  className="input"
                  value={f.pipPosition}
                  onChange={(e) => set('pipPosition', e.target.value as Form['pipPosition'])}
                >
                  {(['tl', 'tr', 'bl', 'br'] as const).map((p) => (
                    <option key={p} value={p}>
                      {t(`rules.positions.${p}`)}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label={`${t('rules.pipSize')}: ${f.pipSize}%`}>
                <input
                  type="range"
                  min={15}
                  max={70}
                  className="w-full"
                  value={f.pipSize}
                  onChange={(e) => set('pipSize', Number(e.target.value))}
                />
              </Field>
            </>
          )}
        </div>

        <Field label={t('rules.viewMode')} hint={t('rules.viewModeHint')}>
          <select
            className="input"
            value={f.viewMode}
            onChange={(e) => set('viewMode', e.target.value as Form['viewMode'])}
          >
            {(['live', 'annotated'] as const).map((m) => (
              <option key={m} value={m}>
                {t(`rules.viewModes.${m}`)}
              </option>
            ))}
          </select>
        </Field>

        <div className="grid items-start gap-4 sm:grid-cols-[1fr_auto]">
          <Field label={t('rules.fit')} hint={t(`rules.fitHints.${f.fitMode}`)}>
            <select
              className="input"
              value={f.fitMode}
              onChange={(e) => set('fitMode', e.target.value as Form['fitMode'])}
            >
              {(['cover', 'contain', 'fill', 'adapt'] as const).map((m) => (
                <option key={m} value={m}>
                  {t(`rules.fits.${m}`)}
                </option>
              ))}
            </select>
            {f.fitMode === 'adapt' && f.mode !== 'pip' && (
              <span className="mt-1 block text-xs text-amber-700">{t('rules.adaptPipOnly')}</span>
            )}
          </Field>
          <div>
            <FitPreview
              mode={f.mode}
              pipPosition={f.pipPosition}
              pipSize={f.pipSize}
              fit={f.fitMode}
              camW={previewSize.w}
              camH={previewSize.h}
            />
            <div className="mt-1 text-[11px] text-slate-500">
              {previewSize.known ? previewCamName : t('rules.fitPreviewDefault')}
            </div>
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          <Field label={t('rules.dwell')} hint={t('rules.dwellHint')}>
            <input
              type="number"
              min={0}
              max={3600}
              className="input"
              value={f.dwellSeconds}
              onChange={(e) => set('dwellSeconds', Number(e.target.value))}
            />
          </Field>
          <Field label={t('rules.cooldown')} hint={t('rules.cooldownHint')}>
            <input
              type="number"
              min={0}
              max={3600}
              className="input"
              value={f.cooldownSeconds}
              onChange={(e) => set('cooldownSeconds', Number(e.target.value))}
            />
          </Field>
          <Field label={t('rules.priority')} hint={t('rules.priorityHint')}>
            <input
              type="number"
              min={-100}
              max={100}
              className="input"
              value={f.priority}
              onChange={(e) => set('priority', Number(e.target.value))}
            />
          </Field>
          <Field label={t('rules.maxShow')} hint={t('rules.maxShowHint')}>
            <input
              type="number"
              min={0}
              max={86400}
              className="input"
              value={f.maxShowSeconds}
              onChange={(e) => set('maxShowSeconds', Number(e.target.value))}
            />
          </Field>
        </div>

        <Field label={t('rules.schedule')}>
          <ScheduleEditor value={f.schedule} onChange={(v) => set('schedule', v)} />
        </Field>

        <Field label={t('rules.banner')} hint={t('rules.bannerHint')}>
          <input
            className="input"
            value={f.bannerText ?? ''}
            onChange={(e) => set('bannerText', e.target.value)}
          />
        </Field>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('rules.sound')}>
            <select
              className="input"
              value={f.sound}
              onChange={(e) => set('sound', e.target.value as Form['sound'])}
            >
              {(['none', 'chime', 'beep'] as const).map((s) => (
                <option key={s} value={s}>
                  {t(`rules.sounds.${s}`)}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <div className="space-y-3">
          <Toggle
            checked={f.pauseAds}
            onChange={(v) => set('pauseAds', v)}
            label={t('rules.pauseAds')}
          />
          <Toggle
            checked={f.prewarm}
            onChange={(v) => set('prewarm', v)}
            label={t('rules.prewarm')}
            hint={t('rules.prewarmHint')}
          />
          <Toggle
            checked={f.enabled}
            onChange={(v) => set('enabled', v)}
            label={t('common.enabled')}
          />
        </div>
      </div>
    </Modal>
  );
}
