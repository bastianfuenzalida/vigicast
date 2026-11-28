import { useState } from 'react';
import { api, type Camera, type PlaylistSummary, type Screen } from '../api';
import { useAuth } from '../auth';
import { useI18n } from '../i18n';
import {
  Badge,
  Button,
  Dot,
  Empty,
  Field,
  fmtAgo,
  Loading,
  Modal,
  PageHeader,
  useAction,
  useData,
  useFeedback,
} from '../ui';

export function ScreensPage() {
  const { t, lang } = useI18n();
  const { isAdmin } = useAuth();
  const { confirm, toast } = useFeedback();
  const screens = useData<Screen[]>('/api/screens', 5000);
  const playlists = useData<PlaylistSummary[]>('/api/playlists');
  const cameras = useData<Camera[]>('/api/cameras');
  const { run } = useAction();
  const [pairOpen, setPairOpen] = useState(false);
  const [edit, setEdit] = useState<Screen | null>(null);
  const [showCam, setShowCam] = useState<Record<number, number | ''>>({});
  const playerUrl = `${location.origin}/player/`;

  const command = async (s: Screen, body: Record<string, unknown>) => {
    const r = await run(() =>
      api.post<{ delivered: boolean }>(`/api/screens/${s.id}/command`, body),
    );
    if (r)
      toast(
        r.delivered ? t('screens.commandSent') : t('screens.commandOffline'),
        r.delivered ? 'ok' : 'error',
      );
    screens.reload();
  };
  const setPlaylist = async (s: Screen, playlistId: number | null) => {
    await run(() => api.put(`/api/screens/${s.id}`, { playlistId }), t('common.saved'));
    screens.reload();
  };
  const remove = async (s: Screen) => {
    if (!(await confirm(t('common.confirmDelete', { name: s.name })))) return;
    await run(() => api.del(`/api/screens/${s.id}`), t('common.deleted'));
    screens.reload();
  };
  const camName = (id: number) => cameras.data?.find((c) => c.id === id)?.name ?? `#${id}`;

  return (
    <>
      <PageHeader
        title={t('screens.title')}
        subtitle={t('screens.subtitle', { url: playerUrl })}
        actions={
          isAdmin && (
            <Button variant="primary" onClick={() => setPairOpen(true)}>
              + {t('screens.add')}
            </Button>
          )
        }
      />
      {screens.loading ? (
        <Loading />
      ) : !screens.data?.length ? (
        <Empty>{t('screens.pairHint', { url: playerUrl })}</Empty>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {screens.data.map((s) => {
            const st = s.lastStatus as {
              currentMedia?: { url?: string };
              state?: string;
              resolution?: string;
              annotatedFallback?: { id: number; reason?: string }[];
            } | null;
            return (
              <div key={s.id} className="card flex flex-col p-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 font-semibold">
                      <Dot ok={s.runtime.online} /> <span className="truncate">{s.name}</span>
                    </div>
                    <div className="text-xs text-slate-500">{s.location || '—'}</div>
                  </div>
                  {s.runtime.online ? (
                    <Badge color="green">{t('common.online')}</Badge>
                  ) : (
                    <Badge color="red">{t('common.offline')}</Badge>
                  )}
                </div>
                <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1 text-xs text-slate-600">
                  <dt className="text-slate-400">{t('screens.lastSeen')}</dt>
                  <dd>{fmtAgo(s.lastSeenAt, lang)}</dd>
                  <dt className="text-slate-400">{t('screens.version')}</dt>
                  <dd>{s.version ?? '—'}</dd>
                  <dt className="text-slate-400">{t('screens.ip')}</dt>
                  <dd>{s.runtime.ip ?? '—'}</dd>
                  <dt className="text-slate-400">{t('common.status')}</dt>
                  <dd className="truncate">
                    {st?.state ?? '—'} {st?.resolution ? `· ${st.resolution}` : ''}
                  </dd>
                </dl>
                {!!st?.annotatedFallback?.length && (
                  <div className="mt-2 rounded bg-amber-50 px-2 py-1 text-xs text-amber-800">
                    ⚠ {t('screens.annotatedFallback')}:{' '}
                    {st.annotatedFallback
                      .map((x) => `${camName(x.id)}${x.reason ? ` (${x.reason})` : ''}`)
                      .join(', ')}
                  </div>
                )}
                {s.runtime.showing && s.runtime.showing.cameraIds.length > 0 && (
                  <div className="mt-2 rounded bg-sky-50 px-2 py-1 text-xs text-sky-800">
                    📹{' '}
                    {t('screens.nowShowing', {
                      cams: s.runtime.showing.cameraIds.map(camName).join(', '),
                    })}
                  </div>
                )}
                <Field label={t('screens.playlist')} className="mt-3">
                  <select
                    className="input"
                    value={s.playlistId ?? ''}
                    onChange={(e) => setPlaylist(s, e.target.value ? Number(e.target.value) : null)}
                  >
                    <option value="">{t('screens.noPlaylist')}</option>
                    {playlists.data?.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </Field>
                <div className="mt-3 flex flex-wrap gap-1.5">
                  <Button size="sm" onClick={() => command(s, { type: 'identify' })}>
                    {t('screens.identify')}
                  </Button>
                  <Button size="sm" onClick={() => command(s, { type: 'reload' })}>
                    ↻ {t('screens.reload')}
                  </Button>
                  {isAdmin && (
                    <>
                      <Button size="sm" onClick={() => setEdit(s)}>
                        {t('common.edit')}
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => remove(s)}>
                        🗑
                      </Button>
                    </>
                  )}
                </div>
                <div className="mt-2 flex gap-1.5">
                  <select
                    className="input py-1 text-xs"
                    value={showCam[s.id] ?? ''}
                    onChange={(e) =>
                      setShowCam({
                        ...showCam,
                        [s.id]: e.target.value ? Number(e.target.value) : '',
                      })
                    }
                  >
                    <option value="">{t('screens.chooseCamera')}</option>
                    {cameras.data?.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                  <Button
                    size="sm"
                    disabled={!showCam[s.id]}
                    onClick={() =>
                      command(s, {
                        type: 'show_camera',
                        cameraId: showCam[s.id],
                        durationSeconds: 30,
                      })
                    }
                  >
                    ▶
                  </Button>
                  <Button size="sm" onClick={() => command(s, { type: 'hide_camera' })}>
                    ■
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {pairOpen && (
        <PairModal
          playerUrl={playerUrl}
          playlists={playlists.data ?? []}
          onClose={() => setPairOpen(false)}
          onPaired={() => {
            setPairOpen(false);
            screens.reload();
          }}
        />
      )}
      {edit && (
        <EditModal
          screen={edit}
          onClose={() => setEdit(null)}
          onSaved={() => {
            setEdit(null);
            screens.reload();
          }}
        />
      )}
    </>
  );
}

function PairModal({
  playerUrl,
  playlists,
  onClose,
  onPaired,
}: {
  playerUrl: string;
  playlists: PlaylistSummary[];
  onClose: () => void;
  onPaired: () => void;
}) {
  const { t } = useI18n();
  const { busy, run } = useAction();
  const [f, setF] = useState({ code: '', name: '', location: '', playlistId: '' as number | '' });
  const submit = async () => {
    const r = await run(
      () =>
        api.post('/api/screens/pair', {
          code: f.code,
          name: f.name,
          location: f.location || null,
          playlistId: f.playlistId || null,
        }),
      t('screens.paired'),
    );
    if (r) onPaired();
  };
  return (
    <Modal
      open
      title={t('screens.add')}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={!/^\d{6}$/.test(f.code) || !f.name}
            onClick={submit}
          >
            {t('common.add')}
          </Button>
        </>
      }
    >
      <p className="mb-4 rounded bg-slate-50 p-3 text-sm text-slate-600">
        {t('screens.pairHint', { url: playerUrl })}
      </p>
      <div className="space-y-3">
        <Field label={t('screens.pairCode')}>
          <input
            className="input text-center font-mono text-3xl tracking-[0.4em]"
            inputMode="numeric"
            maxLength={6}
            value={f.code}
            onChange={(e) => setF({ ...f, code: e.target.value.replace(/\D/g, '') })}
            autoFocus
          />
        </Field>
        <Field label={t('screens.name')}>
          <input
            className="input"
            value={f.name}
            onChange={(e) => setF({ ...f, name: e.target.value })}
            placeholder="TV Caja"
          />
        </Field>
        <Field label={`${t('screens.location')} (${t('common.optional')})`}>
          <input
            className="input"
            value={f.location}
            onChange={(e) => setF({ ...f, location: e.target.value })}
          />
        </Field>
        <Field label={t('screens.playlist')}>
          <select
            className="input"
            value={f.playlistId}
            onChange={(e) =>
              setF({ ...f, playlistId: e.target.value ? Number(e.target.value) : '' })
            }
          >
            <option value="">{t('screens.noPlaylist')}</option>
            {playlists.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Field>
      </div>
    </Modal>
  );
}

function EditModal({
  screen,
  onClose,
  onSaved,
}: {
  screen: Screen;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const { busy, run } = useAction();
  const [f, setF] = useState({
    name: screen.name,
    location: screen.location ?? '',
    notes: screen.notes ?? '',
  });
  const save = async () => {
    const r = await run(
      () =>
        api.put(`/api/screens/${screen.id}`, {
          name: f.name,
          location: f.location || null,
          notes: f.notes || null,
        }),
      t('common.saved'),
    );
    if (r) onSaved();
  };
  return (
    <Modal
      open
      title={screen.name}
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
      <div className="space-y-3">
        <Field label={t('screens.name')}>
          <input
            className="input"
            value={f.name}
            onChange={(e) => setF({ ...f, name: e.target.value })}
          />
        </Field>
        <Field label={t('screens.location')}>
          <input
            className="input"
            value={f.location}
            onChange={(e) => setF({ ...f, location: e.target.value })}
          />
        </Field>
        <Field label={t('recorders.notes')}>
          <textarea
            className="input"
            rows={2}
            value={f.notes}
            onChange={(e) => setF({ ...f, notes: e.target.value })}
          />
        </Field>
      </div>
    </Modal>
  );
}
