import { useState } from 'react';
import { api, type Recorder } from '../api';
import { useI18n } from '../i18n';
import {
  Badge,
  Button,
  Empty,
  ErrorBox,
  Field,
  Loading,
  Modal,
  PageHeader,
  Toggle,
  useAction,
  useData,
  useFeedback,
} from '../ui';

type Form = {
  id?: number;
  name: string;
  brand: Recorder['brand'];
  host: string;
  rtspPort: number;
  httpPort: number;
  useHttps: boolean;
  username: string;
  password: string;
  rtspTemplate: string;
  notes: string;
};

const blank: Form = {
  name: '',
  brand: 'dahua',
  host: '',
  rtspPort: 554,
  httpPort: 80,
  useHttps: false,
  username: 'admin',
  password: '',
  rtspTemplate: '',
  notes: '',
};

interface TestResult {
  ok: boolean;
  error?: string;
  message?: string;
  model?: string;
  channelCount?: number;
}

export function RecordersPage() {
  const { t } = useI18n();
  const { confirm } = useFeedback();
  const list = useData<Recorder[]>('/api/recorders');
  const { run } = useAction();
  const [form, setForm] = useState<Form | null>(null);
  const [discover, setDiscover] = useState<Recorder | null>(null);

  const remove = async (r: Recorder) => {
    if (!(await confirm(t('common.confirmDelete', { name: r.name })))) return;
    await run(() => api.del(`/api/recorders/${r.id}`), t('common.deleted'));
    list.reload();
  };

  return (
    <>
      <PageHeader
        title={t('recorders.title')}
        subtitle={t('recorders.subtitle')}
        actions={
          <Button variant="primary" onClick={() => setForm({ ...blank })}>
            + {t('recorders.add')}
          </Button>
        }
      />
      {list.loading ? (
        <Loading />
      ) : !list.data?.length ? (
        <Empty>{t('recorders.add')}</Empty>
      ) : (
        <div className="card overflow-x-auto">
          <table className="table">
            <thead>
              <tr>
                <th>{t('common.name')}</th>
                <th>{t('recorders.brand')}</th>
                <th>{t('recorders.host')}</th>
                <th>{t('recorders.model')}</th>
                <th>{t('recorders.cameraCount')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.data.map((r) => (
                <tr key={r.id}>
                  <td className="font-medium">{r.name}</td>
                  <td>
                    <Badge>{t(`recorders.brands.${r.brand}`)}</Badge>
                  </td>
                  <td className="font-mono text-xs">
                    {r.host}:{r.rtspPort}
                  </td>
                  <td className="text-slate-500">
                    {r.model ?? '—'}
                    {r.channelCount ? ` · ${r.channelCount} ch` : ''}
                  </td>
                  <td>{r.cameraCount}</td>
                  <td className="text-right whitespace-nowrap">
                    {r.brand !== 'generic' && (
                      <Button size="sm" onClick={() => setDiscover(r)}>
                        {t('recorders.discover')}
                      </Button>
                    )}{' '}
                    <Button
                      size="sm"
                      onClick={() =>
                        setForm({
                          id: r.id,
                          name: r.name,
                          brand: r.brand,
                          host: r.host,
                          rtspPort: r.rtspPort,
                          httpPort: r.httpPort,
                          useHttps: r.useHttps,
                          username: r.username,
                          password: '',
                          rtspTemplate: r.rtspTemplate ?? '',
                          notes: r.notes ?? '',
                        })
                      }
                    >
                      {t('common.edit')}
                    </Button>{' '}
                    <Button size="sm" variant="ghost" onClick={() => remove(r)}>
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
        <RecorderForm
          initial={form}
          onClose={() => setForm(null)}
          onSaved={(r, isNew) => {
            setForm(null);
            list.reload();
            if (isNew && r.brand !== 'generic') setDiscover(r);
          }}
        />
      )}
      {discover && (
        <DiscoverModal
          recorder={discover}
          onClose={() => {
            setDiscover(null);
            list.reload();
          }}
        />
      )}
    </>
  );
}

function RecorderForm({
  initial,
  onClose,
  onSaved,
}: {
  initial: Form;
  onClose: () => void;
  onSaved: (r: Recorder, isNew: boolean) => void;
}) {
  const { t, errorText } = useI18n();
  const { busy, run } = useAction();
  const [f, setF] = useState<Form>(initial);
  const [test, setTest] = useState<TestResult | null>(null);
  const [testing, setTesting] = useState(false);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((p) => ({ ...p, [k]: v }));

  const body = () => ({
    ...f,
    password: f.password || undefined,
    rtspTemplate: f.rtspTemplate || null,
    notes: f.notes || null,
  });

  const doTest = async () => {
    setTesting(true);
    setTest(null);
    try {
      setTest(await api.post<TestResult>('/api/recorders/test', body()));
    } catch (e) {
      setTest({ ok: false, message: errorText(e) });
    } finally {
      setTesting(false);
    }
  };

  const save = async () => {
    const r = await run(
      () =>
        f.id
          ? api.put<Recorder>(`/api/recorders/${f.id}`, body())
          : api.post<Recorder>('/api/recorders', body()),
      t('common.saved'),
    );
    if (r) onSaved(r, !f.id);
  };

  return (
    <Modal
      open
      wide
      title={f.id ? t('recorders.edit') : t('recorders.add')}
      onClose={onClose}
      footer={
        <>
          <Button onClick={doTest} loading={testing} disabled={!f.host}>
            {t('common.test')}
          </Button>
          <div className="flex-1" />
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" loading={busy} disabled={!f.name || !f.host} onClick={save}>
            {t('common.save')}
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('common.name')}>
          <input
            className="input"
            value={f.name}
            onChange={(e) => set('name', e.target.value)}
            placeholder="XVR Tienda"
          />
        </Field>
        <Field label={t('recorders.brand')}>
          <select
            className="input"
            value={f.brand}
            onChange={(e) => set('brand', e.target.value as Form['brand'])}
          >
            {(['dahua', 'hikvision', 'generic'] as const).map((b) => (
              <option key={b} value={b}>
                {t(`recorders.brands.${b}`)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('recorders.host')}>
          <input
            className="input font-mono"
            value={f.host}
            onChange={(e) => set('host', e.target.value)}
            placeholder="192.168.1.108"
          />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('recorders.rtspPort')}>
            <input
              type="number"
              className="input"
              value={f.rtspPort}
              onChange={(e) => set('rtspPort', Number(e.target.value))}
            />
          </Field>
          <Field label={t('recorders.httpPort')}>
            <input
              type="number"
              className="input"
              value={f.httpPort}
              onChange={(e) => set('httpPort', Number(e.target.value))}
            />
          </Field>
        </div>
        <Field label={t('recorders.username')}>
          <input
            className="input"
            value={f.username}
            onChange={(e) => set('username', e.target.value)}
            autoComplete="off"
          />
        </Field>
        <Field
          label={t('recorders.password')}
          hint={f.id ? t('recorders.passwordKeep') : undefined}
        >
          <input
            type="password"
            className="input"
            value={f.password}
            onChange={(e) => set('password', e.target.value)}
            autoComplete="new-password"
            placeholder={f.id ? '********' : ''}
          />
        </Field>
        <div className="sm:col-span-2">
          <Toggle
            checked={f.useHttps}
            onChange={(v) => set('useHttps', v)}
            label={t('recorders.useHttps')}
          />
        </div>
        <Field
          className="sm:col-span-2"
          label={`${t('recorders.template')} (${t('common.optional')})`}
          hint={t('recorders.templateHint')}
        >
          <input
            className="input font-mono text-xs"
            value={f.rtspTemplate}
            onChange={(e) => set('rtspTemplate', e.target.value)}
          />
        </Field>
        <Field className="sm:col-span-2" label={t('recorders.notes')}>
          <textarea
            className="input"
            rows={2}
            value={f.notes}
            onChange={(e) => set('notes', e.target.value)}
          />
        </Field>
      </div>
      {test && (
        <div
          className={`mt-4 rounded-md px-3 py-2 text-sm ${test.ok ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-700'}`}
        >
          {test.ok
            ? `✓ ${t('recorders.testOk')}${test.model ? ` — ${test.model}` : ''}${test.channelCount ? ` · ${test.channelCount} ch` : ''}`
            : `✗ ${t('recorders.testFail')}: ${test.error ? t(`errors.${test.error}`) : ''} ${test.message ?? ''}`}
        </div>
      )}
    </Modal>
  );
}

interface Channel {
  channel: number;
  name: string;
  cameraId: number | null;
}

function DiscoverModal({ recorder, onClose }: { recorder: Recorder; onClose: () => void }) {
  const { t } = useI18n();
  const { busy, run } = useAction();
  const res = useData<{ supported: boolean; channels: Channel[] }>(
    `/api/recorders/${recorder.id}/channels`,
  );
  const [selected, setSelected] = useState<Record<number, string>>({});
  const [streams, setStreams] = useState({ detectStream: 'sub', viewStream: 'sub' });

  const toggle = (c: Channel) =>
    setSelected((s) => {
      const n = { ...s };
      if (c.channel in n) delete n[c.channel];
      else n[c.channel] = c.name;
      return n;
    });
  const count = Object.keys(selected).length;
  const importNow = async () => {
    const channels = Object.entries(selected).map(([ch, name]) => ({ channel: Number(ch), name }));
    const r = await run(() =>
      api.post<{ created: number }>(`/api/recorders/${recorder.id}/import`, {
        channels,
        ...streams,
      }),
    );
    if (r) {
      res.reload();
      setSelected({});
      onClose();
    }
  };

  return (
    <Modal
      open
      wide
      title={`${t('recorders.channels')} — ${recorder.name}`}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t('common.close')}</Button>
          <Button variant="primary" disabled={!count} loading={busy} onClick={importNow}>
            {t('recorders.importSelected', { n: count })}
          </Button>
        </>
      }
    >
      {res.loading ? (
        <div className="text-sm text-slate-500">{t('recorders.discovering')}</div>
      ) : res.error ? (
        <ErrorBox error={res.error} />
      ) : !res.data?.supported ? (
        <p className="text-sm">{t('recorders.noDiscovery')}</p>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-3 text-sm">
            <span className="text-slate-600">{t('recorders.streamsForImport')}:</span>
            <select
              className="input w-auto"
              value={streams.detectStream}
              onChange={(e) => setStreams({ ...streams, detectStream: e.target.value })}
            >
              <option value="sub">{t('cameras.streamSub')}</option>
              <option value="main">{t('cameras.streamMain')}</option>
            </select>
            /
            <select
              className="input w-auto"
              value={streams.viewStream}
              onChange={(e) => setStreams({ ...streams, viewStream: e.target.value })}
            >
              <option value="sub">{t('cameras.streamSub')}</option>
              <option value="main">{t('cameras.streamMain')}</option>
            </select>
            <Button
              size="sm"
              variant="ghost"
              onClick={() =>
                setSelected(
                  Object.fromEntries(
                    res.data!.channels.filter((c) => !c.cameraId).map((c) => [c.channel, c.name]),
                  ),
                )
              }
            >
              ☑ all
            </Button>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            {res.data.channels.map((c) => (
              <label
                key={c.channel}
                className={`flex items-center gap-3 rounded-md border px-3 py-2 text-sm ${c.cameraId ? 'opacity-50' : 'cursor-pointer hover:bg-slate-50'}`}
              >
                <input
                  type="checkbox"
                  disabled={!!c.cameraId}
                  checked={c.channel in selected}
                  onChange={() => toggle(c)}
                />
                <span className="w-10 font-mono text-xs text-slate-500">CH{c.channel}</span>
                {c.channel in selected ? (
                  <input
                    className="input py-1"
                    value={selected[c.channel]}
                    onChange={(e) => setSelected({ ...selected, [c.channel]: e.target.value })}
                    onClick={(e) => e.preventDefault()}
                  />
                ) : (
                  <span className="flex-1">{c.name}</span>
                )}
                {c.cameraId && <Badge color="green">{t('recorders.alreadyImported')}</Badge>}
              </label>
            ))}
          </div>
        </>
      )}
    </Modal>
  );
}
