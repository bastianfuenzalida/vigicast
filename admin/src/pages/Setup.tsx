import { useMemo, useState } from 'react';
import { api } from '../api';
import { applyBrandColors, useAuth } from '../auth';
import { useI18n, type Lang } from '../i18n';
import { Button, ErrorBox, Field } from '../ui';

export function timeZones(): string[] {
  try {
    return Intl.supportedValuesOf('timeZone');
  } catch {
    return [
      'America/Santiago',
      'America/Argentina/Buenos_Aires',
      'America/Lima',
      'America/Bogota',
      'America/Mexico_City',
      'UTC',
    ];
  }
}

export function SetupPage() {
  const { t, setLang, lang } = useI18n();
  const { refresh } = useAuth();
  const zones = useMemo(timeZones, []);
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [f, setF] = useState({
    username: 'admin',
    displayName: '',
    password: '',
    password2: '',
    siteName: '',
    timezone: 'America/Santiago',
    language: lang as Lang,
    productName: 'VigiCast',
    primaryColor: '#0f766e',
    accentColor: '#f59e0b',
  });
  const set = (k: keyof typeof f, v: string) => setF((p) => ({ ...p, [k]: v }));

  const stepValid = [
    /^[a-z0-9._-]{3,32}$/.test(f.username.trim().toLowerCase()) &&
      f.password.length >= 8 &&
      f.password === f.password2,
    f.siteName.trim().length > 0,
    f.productName.trim().length > 0,
  ];

  const finish = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.post('/api/setup', {
        admin: {
          username: f.username,
          password: f.password,
          displayName: f.displayName || undefined,
        },
        siteName: f.siteName,
        timezone: f.timezone,
        language: f.language,
        branding: {
          productName: f.productName,
          primaryColor: f.primaryColor,
          accentColor: f.accentColor,
        },
      });
      await refresh();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const steps = [t('setup.stepAdmin'), t('setup.stepSite'), t('setup.stepBrand')];

  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-slate-900 via-slate-800 to-brand p-4">
      <div className="card w-full max-w-xl p-8">
        <h1 className="text-2xl font-bold">{t('setup.title')}</h1>
        <p className="mt-1 text-sm text-slate-500">{t('setup.subtitle')}</p>

        <ol className="my-6 flex gap-2">
          {steps.map((s, i) => (
            <li
              key={s}
              className={`flex-1 rounded-md border px-3 py-2 text-center text-xs font-medium ${i === step ? 'border-brand bg-brand/10 text-brand' : i < step ? 'border-emerald-300 text-emerald-700' : 'border-slate-200 text-slate-400'}`}
            >
              {i + 1}. {s}
            </li>
          ))}
        </ol>

        <div className="space-y-4">
          {step === 0 && (
            <>
              <Field label={t('setup.username')} hint={t('errors.username_format')}>
                <input
                  className="input"
                  value={f.username}
                  onChange={(e) => set('username', e.target.value)}
                  autoFocus
                />
              </Field>
              <Field label={`${t('setup.displayName')} (${t('common.optional')})`}>
                <input
                  className="input"
                  value={f.displayName}
                  onChange={(e) => set('displayName', e.target.value)}
                />
              </Field>
              <Field label={t('setup.password')}>
                <input
                  type="password"
                  className="input"
                  value={f.password}
                  onChange={(e) => set('password', e.target.value)}
                />
              </Field>
              <Field
                label={t('setup.password2')}
                hint={
                  f.password2 && f.password !== f.password2
                    ? t('setup.passwordMismatch')
                    : undefined
                }
              >
                <input
                  type="password"
                  className="input"
                  value={f.password2}
                  onChange={(e) => set('password2', e.target.value)}
                />
              </Field>
            </>
          )}
          {step === 1 && (
            <>
              <Field label={t('setup.siteName')}>
                <input
                  className="input"
                  value={f.siteName}
                  onChange={(e) => set('siteName', e.target.value)}
                  placeholder="Mascolimp"
                  autoFocus
                />
              </Field>
              <Field label={t('setup.timezone')}>
                <select
                  className="input"
                  value={f.timezone}
                  onChange={(e) => set('timezone', e.target.value)}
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
                  onChange={(e) => {
                    set('language', e.target.value);
                    setLang(e.target.value as Lang);
                  }}
                >
                  <option value="es">Español</option>
                  <option value="en">English</option>
                </select>
              </Field>
            </>
          )}
          {step === 2 && (
            <>
              <Field label={t('setup.productName')}>
                <input
                  className="input"
                  value={f.productName}
                  onChange={(e) => set('productName', e.target.value)}
                />
              </Field>
              <div className="grid grid-cols-2 gap-4">
                <Field label={t('setup.primaryColor')}>
                  <input
                    type="color"
                    className="h-10 w-full rounded border border-slate-300"
                    value={f.primaryColor}
                    onChange={(e) => {
                      set('primaryColor', e.target.value);
                      applyBrandColors(e.target.value, f.accentColor);
                    }}
                  />
                </Field>
                <Field label={t('setup.accentColor')}>
                  <input
                    type="color"
                    className="h-10 w-full rounded border border-slate-300"
                    value={f.accentColor}
                    onChange={(e) => {
                      set('accentColor', e.target.value);
                      applyBrandColors(f.primaryColor, e.target.value);
                    }}
                  />
                </Field>
              </div>
              <div
                className="rounded-lg p-4 text-white"
                style={{ background: f.primaryColor, borderTop: `4px solid ${f.accentColor}` }}
              >
                📹 {f.productName} — {f.siteName}
              </div>
              <p className="text-xs text-slate-500">{t('setup.logoLater')}</p>
            </>
          )}
          <ErrorBox error={error} />
        </div>

        <div className="mt-8 flex justify-between">
          <Button disabled={step === 0} onClick={() => setStep(step - 1)}>
            {t('setup.prev')}
          </Button>
          {step < 2 ? (
            <Button variant="primary" disabled={!stepValid[step]} onClick={() => setStep(step + 1)}>
              {t('setup.next')}
            </Button>
          ) : (
            <Button
              variant="primary"
              loading={busy}
              disabled={!stepValid.every(Boolean)}
              onClick={finish}
            >
              {t('setup.finish')}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
