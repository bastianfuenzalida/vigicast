import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, type Media, type PlaylistItem, type PlaylistSummary, type Settings } from '../api';
import { useI18n } from '../i18n';
import {
  Badge,
  Button,
  Empty,
  Field,
  fmtDuration,
  Loading,
  Modal,
  PageHeader,
  useAction,
  useData,
  useFeedback,
} from '../ui';

export function PlaylistsPage() {
  const { t } = useI18n();
  const nav = useNavigate();
  const { confirm } = useFeedback();
  const list = useData<PlaylistSummary[]>('/api/playlists');
  const { busy, run } = useAction();
  const [newOpen, setNewOpen] = useState(false);
  const [name, setName] = useState('');

  const create = async () => {
    const p = await run(() => api.post<{ id: number }>('/api/playlists', { name }));
    if (p) nav(`/playlists/${p.id}`);
  };
  const remove = async (p: PlaylistSummary) => {
    if (!(await confirm(t('common.confirmDelete', { name: p.name })))) return;
    await run(() => api.del(`/api/playlists/${p.id}`), t('common.deleted'));
    list.reload();
  };

  return (
    <>
      <PageHeader
        title={t('playlists.title')}
        subtitle={t('playlists.subtitle')}
        actions={
          <Button variant="primary" onClick={() => setNewOpen(true)}>
            + {t('playlists.add')}
          </Button>
        }
      />
      {list.loading ? (
        <Loading />
      ) : !list.data?.length ? (
        <Empty>{t('playlists.add')}</Empty>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {list.data.map((p) => (
            <div key={p.id} className="card overflow-hidden">
              <Link
                to={`/playlists/${p.id}`}
                className="grid aspect-[16/6] grid-cols-4 gap-px bg-slate-200"
              >
                {[0, 1, 2, 3].map((i) =>
                  p.thumbs[i] ? (
                    <img key={i} src={p.thumbs[i]!} alt="" className="h-full w-full object-cover" />
                  ) : (
                    <div key={i} className="bg-slate-100" />
                  ),
                )}
              </Link>
              <div className="p-4">
                <div className="flex items-center justify-between">
                  <Link to={`/playlists/${p.id}`} className="font-semibold hover:text-brand">
                    {p.name}
                  </Link>
                  <button onClick={() => remove(p)} className="text-slate-400 hover:text-red-600">
                    🗑
                  </button>
                </div>
                <div className="mt-1 text-xs text-slate-500">
                  {t('playlists.items', { n: p.itemCount })} · {fmtDuration(p.totalMs)}
                </div>
                <div className="mt-2 flex flex-wrap gap-1">
                  {p.screens.map((s) => (
                    <Badge key={s.id} color="blue">
                      ▭ {s.name}
                    </Badge>
                  ))}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
      <Modal
        open={newOpen}
        title={t('playlists.add')}
        onClose={() => setNewOpen(false)}
        footer={
          <>
            <Button onClick={() => setNewOpen(false)}>{t('common.cancel')}</Button>
            <Button variant="primary" loading={busy} disabled={!name.trim()} onClick={create}>
              {t('common.create')}
            </Button>
          </>
        }
      >
        <Field label={t('common.name')}>
          <input
            className="input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoFocus
          />
        </Field>
      </Modal>
    </>
  );
}

export function PlaylistEditorPage() {
  const { id } = useParams();
  const { t } = useI18n();
  const pl = useData<{ id: number; name: string; items: PlaylistItem[] }>(`/api/playlists/${id}`);
  const library = useData<Media[]>('/api/media', 6000);
  const settings = useData<Settings>('/api/settings');
  const { busy, run } = useAction();
  const [items, setItems] = useState<PlaylistItem[]>([]);
  const [name, setName] = useState('');
  const [dirty, setDirty] = useState(false);
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const defSec = settings.data?.defaultImageSeconds ?? 10;

  useEffect(() => {
    if (pl.data) {
      setItems(pl.data.items);
      setName(pl.data.name);
      setDirty(false);
    }
  }, [pl.data]);

  const change = (next: PlaylistItem[]) => {
    setItems(next);
    setDirty(true);
  };
  const add = (m: Media) =>
    change([
      ...items,
      {
        mediaId: m.id,
        durationSeconds: m.kind === 'image' ? defSec : null,
        enabled: true,
        media: m,
      },
    ]);
  const move = (from: number, to: number) => {
    if (from === to) return;
    const next = [...items];
    const [x] = next.splice(from, 1);
    next.splice(to, 0, x);
    change(next);
  };

  const save = async () => {
    await run(async () => {
      if (pl.data && name !== pl.data.name) await api.put(`/api/playlists/${id}`, { name });
      await api.put(
        `/api/playlists/${id}/items`,
        items.map((i) => ({
          mediaId: i.mediaId,
          durationSeconds: i.durationSeconds,
          enabled: i.enabled,
        })),
      );
      setDirty(false);
      return true;
    }, t('common.saved'));
  };

  if (!pl.data) return <Loading />;
  const total = items.reduce(
    (a, i) =>
      a +
      (i.media.kind === 'image' ? (i.durationSeconds ?? defSec) * 1000 : (i.media.durationMs ?? 0)),
    0,
  );

  return (
    <>
      <PageHeader
        title={
          <input
            className="w-full border-b border-transparent bg-transparent outline-none hover:border-slate-300 focus:border-brand"
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setDirty(true);
            }}
          />
        }
        subtitle={`${t('playlists.items', { n: items.length })} · ${t('playlists.totalDuration')}: ${fmtDuration(total)}`}
        actions={
          <>
            <Link to="/playlists">
              <Button>← {t('common.back')}</Button>
            </Link>
            <Button variant="primary" loading={busy} disabled={!dirty} onClick={save}>
              {t('common.save')}
            </Button>
          </>
        }
      />
      {dirty && <div className="mb-4 text-sm text-amber-700">● {t('playlists.unsaved')}</div>}
      <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
        <div>
          {!items.length ? (
            <Empty>{t('playlists.empty')}</Empty>
          ) : (
            <>
              <p className="mb-2 text-xs text-slate-500">{t('playlists.dragHint')}</p>
              <ol className="space-y-2">
                {items.map((it, i) => (
                  <li
                    key={`${it.mediaId}-${i}`}
                    draggable
                    onDragStart={() => setDragIdx(i)}
                    onDragOver={(e) => {
                      e.preventDefault();
                      if (dragIdx !== null && dragIdx !== i) {
                        move(dragIdx, i);
                        setDragIdx(i);
                      }
                    }}
                    onDragEnd={() => setDragIdx(null)}
                    className={`card flex cursor-grab items-center gap-3 p-2 ${dragIdx === i ? 'opacity-50' : ''} ${it.enabled ? '' : 'opacity-60'}`}
                  >
                    <span className="w-6 text-center text-xs text-slate-400">{i + 1}</span>
                    <span className="text-slate-300">⋮⋮</span>
                    <div className="h-12 w-20 shrink-0 overflow-hidden rounded bg-slate-900">
                      {it.media.thumbUrl && (
                        <img
                          src={it.media.thumbUrl}
                          alt=""
                          className="h-full w-full object-cover"
                        />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium">{it.media.originalName}</div>
                      <div className="text-xs text-slate-500">
                        {it.media.kind === 'video' ? `▶ ${fmtDuration(it.media.durationMs)}` : '🖼'}
                        {it.media.status !== 'ready' && (
                          <Badge color="amber">{it.media.status}</Badge>
                        )}
                      </div>
                    </div>
                    {it.media.kind === 'image' && (
                      <label className="flex items-center gap-1 text-xs text-slate-500">
                        <input
                          type="number"
                          min={1}
                          max={3600}
                          className="input w-16 py-1"
                          value={it.durationSeconds ?? defSec}
                          onChange={(e) =>
                            change(
                              items.map((x, k) =>
                                k === i
                                  ? { ...x, durationSeconds: Number(e.target.value) || 1 }
                                  : x,
                              ),
                            )
                          }
                        />
                        s
                      </label>
                    )}
                    <input
                      type="checkbox"
                      title={t('common.enabled')}
                      checked={it.enabled}
                      onChange={(e) =>
                        change(
                          items.map((x, k) => (k === i ? { ...x, enabled: e.target.checked } : x)),
                        )
                      }
                    />
                    <button
                      className="px-2 text-slate-400 hover:text-red-600"
                      onClick={() => change(items.filter((_, k) => k !== i))}
                    >
                      ✕
                    </button>
                  </li>
                ))}
              </ol>
            </>
          )}
        </div>
        <div>
          <h2 className="font-semibold">{t('playlists.library')}</h2>
          <p className="mb-3 text-xs text-slate-500">{t('playlists.libraryHint')}</p>
          <div className="grid max-h-[70vh] grid-cols-2 gap-2 overflow-y-auto pr-1">
            {library.data?.map((m) => (
              <button
                key={m.id}
                disabled={m.status === 'error'}
                onClick={() => add(m)}
                className="card overflow-hidden text-left transition hover:ring-2 hover:ring-brand disabled:opacity-40"
              >
                <div className="relative aspect-video bg-slate-900">
                  {m.thumbUrl && (
                    <img src={m.thumbUrl} alt="" className="h-full w-full object-cover" />
                  )}
                  {m.status === 'processing' && (
                    <span className="absolute top-1 left-1">
                      <Badge color="amber">…</Badge>
                    </span>
                  )}
                </div>
                <div className="truncate p-1.5 text-xs">{m.originalName}</div>
              </button>
            ))}
          </div>
        </div>
      </div>
    </>
  );
}
