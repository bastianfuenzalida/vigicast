import { useState, type FormEvent } from 'react';
import { api, type Me } from '../api';
import { useAuth } from '../auth';
import { useI18n } from '../i18n';
import { Button, ErrorBox, Field } from '../ui';

export function LoginPage() {
  const { t } = useI18n();
  const { info, setMe } = useAuth();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setMe(await api.post<Me>('/api/auth/login', { username, password }));
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-slate-900 via-slate-800 to-brand p-4">
      <form onSubmit={submit} className="card w-full max-w-sm space-y-4 p-8">
        <div className="mb-2 text-center">
          {info?.logoUrl && <img src={info.logoUrl} alt="" className="mx-auto mb-3 max-h-16" />}
          <div className="text-xl font-bold">{info?.productName}</div>
          <div className="text-sm text-slate-500">{info?.siteName}</div>
        </div>
        <Field label={t('login.username')}>
          <input
            className="input"
            autoComplete="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoFocus
          />
        </Field>
        <Field label={t('login.password')}>
          <input
            className="input"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
        <ErrorBox error={error} />
        <Button
          variant="primary"
          className="w-full"
          loading={busy}
          disabled={!username || !password}
        >
          {t('login.submit')}
        </Button>
      </form>
    </div>
  );
}
