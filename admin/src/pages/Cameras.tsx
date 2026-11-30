import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type Camera, type Recorder } from '../api';
import { LivePreview } from '../components/LivePreview';
import { useI18n } from '../i18n';
import {
  Badge,
  Button,
  Empty,
  Field,
  Loading,
  Modal,
  PageHeader,
  Tabs,
  Toggle,
  useAction,
  useData,
  useFeedback,
} from '../ui';

type Form = {
  id?: number;
  name: string;
  sourceType: 'recorder' | 'rtsp';
  recorderId: number | null;
  channel: number | null;
  rtspMain: string;
  rtspSub: string;
  detectStream: 'main' | 'sub';
  viewStream: 'main' | 'sub';
  viewTranscode: boolean;
  detectWidth: number | null;
  detectHeight: number | null;
  detectFps: number;
  trackObjects: string[];
  objectScores: Record<string, number>;
  annotatedFps: number;
  /** read-only, from the API */
  annotatedInUse: boolean;
  enabled: boolean;
};

const fromCamera = (c: Camera): Form => ({
  id: c.id,
  name: c.name,
  sourceType: c.sourceType,
  recorderId: c.recorderId,
  channel: c.channel,
  rtspMain: c.sourceType === 'rtsp' ? (c.urls.main ?? '') : '',
  rtspSub: c.sourceType === 'rtsp' ? (c.urls.sub ?? '') : '',
  detectStream: c.detectStream,
  viewStream: c.viewStream,
  viewTranscode: c.viewTranscode,
  detectWidth: c.detectWidth,
  detectHeight: c.detectHeight,
  detectFps: c.detectFps,
  trackObjects: c.trackObjects?.length ? c.trackObjects : ['person'],
  objectScores: c.objectScores ?? {},
  annotatedFps: c.annotatedFps ?? 5,
  annotatedInUse: !!c.annotatedInUse,
  enabled: c.enabled,
});

/** COCO labels offered in the panel (labels shown in the UI language). */
const VEHICLES = new Set(['car', 'motorcycle', 'bicycle', 'truck', 'bus']);
/** Same defaults as core (db/schema.ts): person 0.6, vehicles 0.7, animals 0.6. */
export const defaultObjectScore = (l: string) => (VEHICLES.has(l) ? 0.7 : 0.6);

export const TRACKABLE = [
  'person',
  'car',
  'motorcycle',
  'bicycle',
  'truck',
  'bus',
  'dog',
  'cat',
  'bird',
];

export function CamerasPage() {
  const { t } = useI18n();
  const { confirm } = useFeedback();
  const cams = useData<Camera[]>('/api/cameras');
  const recs = useData<Recorder[]>('/api/recorders');
  const { run } = useAction();
  const [form, setForm] = useState<Form | null>(null);
  const [preview, setPreview] = useState<Camera | null>(null);

  const recName = (id: number | null) => recs.data?.find((r) => r.id === id)?.name ?? '—';
  const blank = (): Form => ({
    name: '',
    sourceType: recs.data?.length ? 'recorder' : 'rtsp',
    recorderId: recs.data?.[0]?.id ?? null,
    channel: 1,
    rtspMain: '',
    rtspSub: '',
    detectStream: 'sub',
    viewStream: 'sub',
    viewTranscode: false,
    detectWidth: null,
    detectHeight: null,
    detectFps: 5,
    trackObjects: ['person'],
    objectScores: {},
    annotatedFps: 5,
    annotatedInUse: false,
    enabled: true,
  });

  const remove = async (c: Camera) => {
    if (!(await confirm(t('common.confirmDelete', { name: c.name })))) return;
    await run(() => api.del(`/api/cameras/${c.id}`), t('common.deleted'));
    cams.reload();
  };

  return (
    <>
      <PageHeader
        title={t('cameras.title')}
        subtitle={t('cameras.subtitle')}
        actions={
          <Button variant="primary" onClick={() => setForm(blank())}>
            + {t('cameras.add')}
          </Button>
        }
      />
      {cams.loading ? (
        <Loading />
      ) : !cams.data?.length ? (
        <Empty>{t('cameras.add')}</Empty>
      ) : (
        <div className="card overflow-x-auto">
          <table className="table">
            <thead>
              <tr>
                <th>{t('common.name')}</th>
                <th>{t('cameras.source')}</th>
                <th>
                  {t('cameras.detectStream')} / {t('cameras.viewStream')}
                </th>
                <th>{t('cameras.zones')}</th>
                <th>{t('common.status')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {cams.data.map((c) => (
                <tr key={c.id}>
                  <td className="font-medium">{c.name}</td>
                  <td className="text-slate-600">
                    {c.sourceType === 'recorder' ? (
                      `${recName(c.recorderId)} · CH${c.channel}`
                    ) : (
                      <span className="font-mono text-xs">{c.urls.main}</span>
                    )}
                  </td>
                  <td className="text-xs">
                    {c.detectStream} / {c.viewStream}
                    {c.viewTranscode && <Badge color="amber">H.264</Badge>}
                    <div className="mt-0.5">
                      {c.detectWidth && c.detectHeight ? (
                        <span className="text-slate-400">
                          {c.detectWidth}×{c.detectHeight}
                        </span>
                      ) : (
                        <Badge color="red">⚠ {t('cameras.detectSizeMissing')}</Badge>
                      )}
                    </div>
                  </td>
                  <td>
                    <Link to={`/cameras/${c.id}/zones`} className="text-brand hover:underline">
                      {c.zoneCount} ✎
                    </Link>
                  </td>
                  <td>
                    {c.enabled ? (
                      <Badge color="green">{t('common.enabled')}</Badge>
                    ) : (
                      <Badge>{t('common.disabled')}</Badge>
                    )}
                  </td>
                  <td className="text-right whitespace-nowrap">
                    <Button size="sm" onClick={() => setPreview(c)}>
                      👁 {t('cameras.snapshot')}
                    </Button>{' '}
                    <Link to={`/cameras/${c.id}/zones`}>
                      <Button size="sm">{t('cameras.editZones')}</Button>
                    </Link>{' '}
                    <Button size="sm" onClick={() => setForm(fromCamera(c))}>
                      {t('common.edit')}
                    </Button>{' '}
                    <Button size="sm" variant="ghost" onClick={() => remove(c)}>
                      🗑
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {form && (
        <CameraForm
          initial={form}
          recorders={recs.data ?? []}
          onClose={() => setForm(null)}
          onSaved={() => {
            setForm(null);
            cams.reload();
          }}
        />
      )}
      {preview && (
        <PreviewModal camera={preview} onClose={() => setPreview(null)} onChanged={cams.reload} />
      )}
    </>
  );
}

function CameraForm({
  initial,
  recorders,
  onClose,
  onSaved,
}: {
  initial: Form;
  recorders: Recorder[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const { busy, run } = useAction();
  const [f, setF] = useState<Form>(initial);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((p) => ({ ...p, [k]: v }));

  const save = async () => {
    const body = {
      ...f,
      annotatedInUse: undefined,
      detectWidth: f.detectWidth || null,
      detectHeight: f.detectHeight || null,
      rtspMain: f.sourceType === 'rtsp' ? f.rtspMain : undefined,
      rtspSub: f.sourceType === 'rtsp' ? f.rtspSub : undefined,
    };
    const ok = await run(
      () => (f.id ? api.put(`/api/cameras/${f.id}`, body) : api.post('/api/cameras', body)),
      t('common.saved'),
    );
    if (ok) onSaved();
  };

  const streamSelect = (k: 'detectStream' | 'viewStream') => (
    <select
      className="input"
      value={f[k]}
      onChange={(e) => set(k, e.target.value as 'main' | 'sub')}
    >
      <option value="sub">{t('cameras.streamSub')}</option>
      <option value="main">{t('cameras.streamMain')}</option>
    </select>
  );

  return (
    <Modal
      open
      wide
      title={f.id ? t('cameras.edit') : t('cameras.add')}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" loading={busy} disabled={!f.name} onClick={save}>
            {t('common.save')}
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('common.name')} className="sm:col-span-2">
          <input
            className="input"
            value={f.name}
            onChange={(e) => set('name', e.target.value)}
            placeholder="Entrada"
          />
        </Field>
        <Field label={t('cameras.source')} className="sm:col-span-2">
          <div className="flex gap-4 text-sm">
            {(['recorder', 'rtsp'] as const).map((s) => (
              <label key={s} className="flex items-center gap-2">
                <input
                  type="radio"
                  checked={f.sourceType === s}
                  onChange={() => set('sourceType', s)}
                />
                {t(s === 'recorder' ? 'cameras.sourceRecorder' : 'cameras.sourceRtsp')}
              </label>
            ))}
          </div>
        </Field>
        {f.sourceType === 'recorder' ? (
          <>
            <Field label={t('cameras.recorder')}>
              <select
                className="input"
                value={f.recorderId ?? ''}
                onChange={(e) => set('recorderId', Number(e.target.value) || null)}
              >
                <option value="">—</option>
                {recorders.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t('cameras.channel')}>
              <input
                type="number"
                min={1}
                className="input"
                value={f.channel ?? ''}
                onChange={(e) => set('channel', Number(e.target.value) || null)}
              />
            </Field>
          </>
        ) : (
          <>
            <Field label={t('cameras.rtspMain')} className="sm:col-span-2">
              <input
                className="input font-mono text-xs"
                value={f.rtspMain}
                onChange={(e) => set('rtspMain', e.target.value)}
                placeholder="rtsp://user:pass@192.168.1.50:554/stream1"
              />
            </Field>
            <Field
              label={`${t('cameras.rtspSub')} (${t('common.optional')})`}
              className="sm:col-span-2"
            >
              <input
                className="input font-mono text-xs"
                value={f.rtspSub}
                onChange={(e) => set('rtspSub', e.target.value)}
              />
            </Field>
          </>
        )}
        <Field label={t('cameras.detectStream')}>{streamSelect('detectStream')}</Field>
        <Field label={t('cameras.viewStream')}>{streamSelect('viewStream')}</Field>
        <div className="sm:col-span-2">
          <Toggle
            checked={f.viewTranscode}
            onChange={(v) => set('viewTranscode', v)}
            label={t('cameras.viewTranscode')}
            hint={t('cameras.viewTranscodeHint')}
          />
        </div>
        <Field label={t('cameras.detectSize')} hint={t('cameras.detectSizeHint')}>
          <div className="flex items-center gap-2">
            <input
              type="number"
              className="input"
              placeholder="704"
              value={f.detectWidth ?? ''}
              onChange={(e) => set('detectWidth', Number(e.target.value) || null)}
            />
            ×
            <input
              type="number"
              className="input"
              placeholder="480"
              value={f.detectHeight ?? ''}
              onChange={(e) => set('detectHeight', Number(e.target.value) || null)}
            />
          </div>
        </Field>
        <Field label={t('cameras.detectFps')}>
          <input
            type="number"
            min={1}
            max={30}
            className="input"
            value={f.detectFps}
            onChange={(e) => set('detectFps', Number(e.target.value))}
          />
        </Field>
        <Field
          label={t('cameras.trackObjects')}
          hint={t('cameras.trackObjectsHint')}
          className="sm:col-span-2"
        >
          <div className="grid grid-cols-1 gap-x-6 gap-y-1.5 sm:grid-cols-3">
            {TRACKABLE.map((l) => {
              const on = f.trackObjects.includes(l);
              return (
                <div key={l} className="flex items-center gap-2 text-sm">
                  <label className="flex flex-1 items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={on}
                      onChange={(e) => {
                        const next = e.target.checked
                          ? [...f.trackObjects, l]
                          : f.trackObjects.filter((x) => x !== l);
                        if (next.length) set('trackObjects', next);
                      }}
                    />
                    {t(`zones.labels.${l}`)}
                  </label>
                  {on && (
                    <input
                      type="number"
                      min={0.3}
                      max={0.95}
                      step={0.05}
                      title={t('cameras.objectScore')}
                      className="input w-20 py-1 text-xs"
                      value={f.objectScores[l] ?? defaultObjectScore(l)}
                      onChange={(e) => {
                        const v = Math.min(
                          0.95,
                          Math.max(0.3, Number(e.target.value) || defaultObjectScore(l)),
                        );
                        set('objectScores', { ...f.objectScores, [l]: Math.round(v * 100) / 100 });
                      }}
                    />
                  )}
                </div>
              );
            })}
          </div>
          <span className="mt-1 block text-xs text-slate-500">{t('cameras.objectScoreHint')}</span>
        </Field>
        <Field label={t('cameras.annotatedFps')} hint={t('cameras.annotatedFpsHint')}>
          <input
            type="number"
            min={2}
            max={10}
            className="input"
            value={f.annotatedFps}
            onChange={(e) =>
              set('annotatedFps', Math.min(10, Math.max(2, Number(e.target.value) || 5)))
            }
          />
        </Field>
        {f.annotatedFps > f.detectFps && (
          <div className="self-end rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800">
            ⚠{' '}
            {t(
              f.annotatedInUse
                ? 'cameras.annotatedCpuWarningActive'
                : 'cameras.annotatedCpuWarningInactive',
              { det: f.detectFps, fps: Math.min(10, f.annotatedFps) },
            )}
          </div>
        )}
        <div className="sm:col-span-2">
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

interface ProbeResult {
  ok: boolean;
  error?: string;
  video?: { codec: string; width?: number; height?: number; fps?: number };
  warnings: string[];
  savedDetectSize?: boolean;
}

function PreviewModal({
  camera,
  onClose,
  onChanged,
}: {
  camera: Camera;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { t } = useI18n();
  const { toast } = useFeedback();
  const { busy, run } = useAction();
  const [tab, setTab] = useState<'snapshot' | 'live' | 'annotated'>('snapshot');
  const [nonce, setNonce] = useState(Date.now());
  const [imgError, setImgError] = useState(false);
  const [probe, setProbe] = useState<ProbeResult | null>(null);
  const [probing, setProbing] = useState<'main' | 'sub' | null>(null);

  const doProbe = async (stream: 'main' | 'sub') => {
    setProbing(stream);
    setProbe(null);
    const r = await run(() => api.post<ProbeResult>(`/api/cameras/${camera.id}/probe`, { stream }));
    setProbing(null);
    if (r) {
      setProbe(r);
      if (r.savedDetectSize) {
        toast(
          t('cameras.detectSizeSaved', { w: r.video?.width ?? '?', h: r.video?.height ?? '?' }),
        );
        onChanged();
      }
    }
  };
  const fire = async () => {
    const r = await run(() =>
      api.post<{ matchingRules: number }>('/api/triggers/manual', {
        cameraId: camera.id,
        durationSeconds: 10,
      }),
    );
    if (r)
      toast(
        r.matchingRules ? t('cameras.manualFired', { n: r.matchingRules }) : t('cameras.noRules'),
        r.matchingRules ? 'ok' : 'error',
      );
  };

  return (
    <Modal
      open
      wide
      title={camera.name}
      onClose={onClose}
      footer={<Button onClick={onClose}>{t('common.close')}</Button>}
    >
      <Tabs
        tabs={[
          { id: 'snapshot', label: t('cameras.snapshot') },
          { id: 'live', label: t('cameras.live') },
          { id: 'annotated', label: t('cameras.annotated') },
        ]}
        value={tab}
        onChange={setTab}
      />
      {tab === 'snapshot' ? (
        <div className="relative aspect-video overflow-hidden rounded-lg bg-slate-900">
          {!imgError ? (
            <img
              src={`/api/cameras/${camera.id}/snapshot?t=${nonce}`}
              alt=""
              className="h-full w-full object-contain"
              onError={() => setImgError(true)}
            />
          ) : (
            <div className="flex h-full items-center justify-center text-sm text-slate-300">
              {t('errors.snapshot_failed')}
            </div>
          )}
        </div>
      ) : tab === 'live' ? (
        <>
          <LivePreview cameraId={camera.id} name={camera.name} />
          <p className="mt-2 text-xs text-slate-500">{t('cameras.liveHint')}</p>
        </>
      ) : (
        <>
          {/* native MJPEG: the browser keeps one connection open while this tab is shown */}
          <div className="relative aspect-video overflow-hidden rounded-lg bg-black">
            <img
              src={`/live-annotated/${camera.id}?t=${nonce}`}
              alt=""
              className="h-full w-full object-contain"
            />
          </div>
          <p className="mt-2 text-xs text-slate-500">{t('cameras.annotatedHint')}</p>
        </>
      )}
      <div className="mt-4 flex flex-wrap gap-2">
        <Button
          size="sm"
          onClick={() => {
            setImgError(false);
            setNonce(Date.now());
          }}
        >
          ↻ {t('common.refresh')}
        </Button>
        <Button size="sm" loading={probing === 'main'} onClick={() => doProbe('main')}>
          {t('cameras.probe')} (main){camera.detectStream === 'main' ? ' · det' : ''}
        </Button>
        <Button size="sm" loading={probing === 'sub'} onClick={() => doProbe('sub')}>
          {t('cameras.probe')} (sub){camera.detectStream === 'sub' ? ' · det' : ''}
        </Button>
        <div className="flex-1" />
        <Button size="sm" variant="primary" loading={busy && !probing} onClick={fire}>
          ▶ {t('cameras.showOnScreens')}
        </Button>
      </div>
      {probe && (
        <div
          className={`mt-3 rounded-md px-3 py-2 text-sm ${probe.ok ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-700'}`}
        >
          {probe.ok && probe.video
            ? t('cameras.probeOk', {
                codec: probe.video.codec,
                w: probe.video.width ?? '?',
                h: probe.video.height ?? '?',
                fps: probe.video.fps ?? '?',
              })
            : `✗ ${probe.error ?? ''}`}
          {probe.warnings.includes('hevc_needs_transcode') && (
            <div className="mt-1 text-amber-700">⚠ {t('cameras.hevcWarning')}</div>
          )}
        </div>
      )}
      <div className="mt-4 text-xs text-slate-500">
        <div className="font-medium">{t('cameras.urls')}</div>
        <div className="font-mono break-all">main: {camera.urls.main}</div>
        <div className="font-mono break-all">sub: {camera.urls.sub}</div>
      </div>
    </Modal>
  );
}
