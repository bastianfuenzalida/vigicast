import { useState } from 'react';
import { api, type Role, type User } from '../api';
import { useAuth } from '../auth';
import { useI18n } from '../i18n';
import {
  Badge,
  Button,
  Field,
  fmtAgo,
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
  username: string;
  displayName: string;
  role: Role;
  password: string;
  disabled: boolean;
};

export function UsersPage() {
  const { t, lang } = useI18n();
  const { me } = useAuth();
  const { confirm } = useFeedback();
  const users = useData<User[]>('/api/users');
  const { busy, run } = useAction();
  const [form, setForm] = useState<Form | null>(null);

  const save = async () => {
    if (!form) return;
    const body = form.id
      ? {
          displayName: form.displayName || null,
          role: form.role,
          disabled: form.disabled,
          password: form.password || undefined,
        }
      : {
          username: form.username,
          displayName: form.displayName || null,
          role: form.role,
          password: form.password,
        };
    const r = await run(
      () => (form.id ? api.put(`/api/users/${form.id}`, body) : api.post('/api/users', body)),
      t('common.saved'),
    );
    if (r) {
      setForm(null);
      users.reload();
    }
  };
  const remove = async (u: User) => {
    if (!(await confirm(t('common.confirmDelete', { name: u.username })))) return;
    await run(() => api.del(`/api/users/${u.id}`), t('common.deleted'));
    users.reload();
  };

  return (
    <>
      <PageHeader
        title={t('users.title')}
        subtitle={t('users.subtitle')}
        actions={
          <Button
            variant="primary"
            onClick={() =>
              setForm({
                username: '',
                displayName: '',
                role: 'operator',
                password: '',
                disabled: false,
              })
            }
          >
            + {t('users.add')}
          </Button>
        }
      />
      {users.loading ? (
        <Loading />
      ) : (
        <div className="card overflow-x-auto">
          <table className="table">
            <thead>
              <tr>
                <th>{t('users.username')}</th>
                <th>{t('users.displayName')}</th>
                <th>{t('users.role')}</th>
                <th>{t('users.lastLogin')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {users.data?.map((u) => (
                <tr key={u.id} className={u.disabled ? 'opacity-50' : ''}>
                  <td className="font-medium">
                    {u.username} {u.id === me?.id && <Badge color="blue">{t('users.you')}</Badge>}
                  </td>
                  <td>{u.displayName ?? '—'}</td>
                  <td>
                    <Badge color={u.role === 'admin' ? 'amber' : 'slate'}>
                      {t(`roles.${u.role}`)}
                    </Badge>
                    {u.disabled && <Badge color="red">{t('users.disabled')}</Badge>}
                  </td>
                  <td className="text-slate-500">
                    {u.lastLoginAt ? fmtAgo(u.lastLoginAt, lang) : t('common.never')}
                  </td>
                  <td className="text-right whitespace-nowrap">
                    <Button
                      size="sm"
                      onClick={() =>
                        setForm({
                          id: u.id,
                          username: u.username,
                          displayName: u.displayName ?? '',
                          role: u.role,
                          password: '',
                          disabled: u.disabled,
                        })
                      }
                    >
                      {t('common.edit')}
                    </Button>{' '}
                    {u.id !== me?.id && (
                      <Button size="sm" variant="ghost" onClick={() => remove(u)}>
                        🗑
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {form && (
        <Modal
          open
          title={form.id ? form.username : t('users.add')}
          onClose={() => setForm(null)}
          footer={
            <>
              <Button onClick={() => setForm(null)}>{t('common.cancel')}</Button>
              <Button
                variant="primary"
                loading={busy}
                disabled={
                  (!form.id && (!form.username || form.password.length < 8)) ||
                  (!!form.password && form.password.length < 8)
                }
                onClick={save}
              >
                {t('common.save')}
              </Button>
            </>
          }
        >
          <div className="space-y-3">
            {!form.id && (
              <Field label={t('users.username')} hint={t('errors.username_format')}>
                <input
                  className="input"
                  value={form.username}
                  onChange={(e) => setForm({ ...form, username: e.target.value })}
                />
              </Field>
            )}
            <Field label={t('users.displayName')}>
              <input
                className="input"
                value={form.displayName}
                onChange={(e) => setForm({ ...form, displayName: e.target.value })}
              />
            </Field>
            <Field label={t('users.role')}>
              <select
                className="input"
                value={form.role}
                onChange={(e) => setForm({ ...form, role: e.target.value as Role })}
              >
                <option value="operator">{t('roles.operator')}</option>
                <option value="admin">{t('roles.admin')}</option>
              </select>
            </Field>
            <Field
              label={form.id ? t('users.newPassword') : t('users.password')}
              hint={t('setup.passwordShort')}
            >
              <input
                type="password"
                className="input"
                autoComplete="new-password"
                value={form.password}
                onChange={(e) => setForm({ ...form, password: e.target.value })}
              />
            </Field>
            {form.id && form.id !== me?.id && (
              <Toggle
                checked={form.disabled}
                onChange={(v) => setForm({ ...form, disabled: v })}
                label={t('users.disabled')}
              />
            )}
          </div>
        </Modal>
      )}
    </>
  );
}
