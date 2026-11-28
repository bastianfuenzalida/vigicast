import { useRef, useState } from 'react';
import { api, upload, type Media, type Settings } from '../api';
import { useI18n } from '../i18n';
import {
  Badge,
  Button,
  Empty,
  fmtBytes,
  fmtDuration,
  Loading,
  PageHeader,
  useAction,
  useData,
  useFeedback,
} from '../ui';

interface Upload {
  key: string;
  name: string;
  pct: number;
  error?: string;
}

export function ContentPage() {
  const { t, errorText } = useI18n();
  const { confirm } = useFeedback();
  const settings = useData<Settings>('/api/settings');
  const list = useData<Media[]>('/api/media', 4000);
  const { run } = useAction();
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const maxMb = settings.data?.maxUploadMb ?? 500;

  const startUploads = (files: FileList | File[]) => {
    for (const file of Array.from(files)) {
      const key = `${file.name}-${Date.now()}-${Math.random()}`;
      setUploads((u) => [...u, { key, name: file.name, pct: 0 }]);
      if (file.size > maxMb * 1024 * 1024) {
        setUploads((u) =>
          u.map((x) => (x.key === key ? { ...x, error: t('errors.file_too_large') } : x)),
        );
        continue;
      }
      const job = upload<Media>('/api/media', file, (pct) =>
        setUploads((u) => u.map((x) => (x.key === key ? { ...x, pct } : x))),
      );
      job.promise
        .then(() => {
          setUploads((u) => u.filter((x) => x.key !== key));
          list.reload();
        })
        .catch((e) =>
          setUploads((u) => u.map((x) => (x.key === key ? { ...x, error: errorText(e) } : x))),
        );
    }
  };

  const remove = async (m: Media) => {
    if (!(await confirm(t('common.confirmDelete', { name: m.originalName })))) return;
    await run(() => api.del(`/api/media/${m.id}`), t('common.deleted'));
    list.reload();
  };

  return (
    <>
      <PageHeader
        title={t('content.title')}
        subtitle={t('content.subtitle')}
        actions={
          <Button variant="primary" onClick={() => input.current?.click()}>
            ⬆ {t('content.upload')}
          </Button>
        }
      />
      <input
        ref={input}
        type="file"
        multiple
        accept="video/*,image/*"
        className="hidden"
        onChange={(e) => {
          if (e.target.files) startUploads(e.target.files);
          e.target.value = '';
        }}
      />
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          startUploads(e.dataTransfer.files);
        }}
        onClick={() => input.current?.click()}
        className={`mb-6 cursor-pointer rounded-xl border-2 border-dashed p-8 text-center text-sm transition ${over ? 'border-brand bg-brand/5 text-brand' : 'border-slate-300 text-slate-500 hover:border-slate-400'}`}
      >
        {t('content.dropHint', { mb: maxMb })}
      </div>

      {uploads.length > 0 && (
        <div className="mb-6 space-y-2">
          {uploads.map((u) => (
            <div key={u.key} className="card p-3 text-sm">
              <div className="flex justify-between">
                <span className="truncate">{t('content.uploading', { name: u.name })}</span>
                <span className={u.error ? 'text-red-600' : 'text-slate-500'}>
                  {u.error ?? `${u.pct}%`}
                </span>
              </div>
              {!u.error && (
                <div className="mt-2 h-2 overflow-hidden rounded bg-slate-100">
                  <div className="h-full bg-brand transition-all" style={{ width: `${u.pct}%` }} />
                </div>
              )}
              {u.error && (
                <button
                  className="mt-1 text-xs text-slate-500 underline"
                  onClick={() => setUploads((x) => x.filter((y) => y.key !== u.key))}
                >
                  {t('common.close')}
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {list.loading ? (
        <Loading />
      ) : !list.data?.length ? (
        <Empty>{t('content.empty')}</Empty>
      ) : (
        <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-5">
          {list.data.map((m) => (
            <div key={m.id} className="card overflow-hidden">
              <div className="relative aspect-video bg-slate-900">
                {m.thumbUrl ? (
                  <img src={m.thumbUrl} alt="" className="h-full w-full object-cover" />
                ) : (
                  <div className="flex h-full items-center justify-center text-2xl text-slate-500">
                    {m.kind === 'video' ? '▶' : '🖼'}
                  </div>
                )}
                <div className="absolute top-2 left-2">
                  {m.status === 'ready' ? null : m.status === 'processing' ? (
                    <Badge color="amber">{t('content.processing')}…</Badge>
                  ) : (
                    <Badge color="red">{t('content.error')}</Badge>
                  )}
                </div>
                {m.kind === 'video' && m.durationMs && (
                  <span className="absolute right-2 bottom-2 rounded bg-black/70 px-1.5 text-xs text-white">
                    {fmtDuration(m.durationMs)}
                  </span>
                )}
              </div>
              <div className="p-3">
                <div className="truncate text-sm font-medium" title={m.originalName}>
                  {m.originalName}
                </div>
                <div className="mt-1 flex items-center justify-between text-xs text-slate-500">
                  <span>
                    {fmtBytes(m.sizeBytes)}
                    {m.width ? ` · ${m.width}×${m.height}` : ''}
                  </span>
                  <button onClick={() => remove(m)} className="hover:text-red-600">
                    🗑
                  </button>
                </div>
                {!!m.usedIn && (
                  <div className="mt-1 text-xs text-slate-400">
                    {t('content.usedIn', { n: m.usedIn })}
                  </div>
                )}
                {m.error && (
                  <div className="mt-1 truncate text-xs text-red-600" title={m.error}>
                    {m.error}
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
