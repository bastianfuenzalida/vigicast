import { useState, type ReactNode } from 'react';
import { Navigate, NavLink, Route, Routes } from 'react-router-dom';
import { api } from './api';
import { useAuth } from './auth';
import { useI18n, type Lang } from './i18n';
import { Button, Field, Loading, Modal, useAction } from './ui';
import { CamerasPage } from './pages/Cameras';
import { ContentPage } from './pages/Content';
import { DashboardPage } from './pages/Dashboard';
import { LoginPage } from './pages/Login';
import { PlaylistEditorPage, PlaylistsPage } from './pages/Playlists';
import { RecordersPage } from './pages/Recorders';
import { RulesPage } from './pages/Rules';
import { ScreensPage } from './pages/Screens';
import { SetupPage } from './pages/Setup';
import { SystemPage } from './pages/System';
import { UsersPage } from './pages/Users';
import { ZoneEditorPage } from './pages/ZoneEditor';

const NAV: { to: string; key: string; icon: string; admin?: boolean }[] = [
  { to: '/', key: 'dashboard', icon: '⌂' },
  { to: '/recorders', key: 'recorders', icon: '▣', admin: true },
  { to: '/cameras', key: 'cameras', icon: '◉', admin: true },
  { to: '/screens', key: 'screens', icon: '▭' },
  { to: '/content', key: 'content', icon: '▶' },
  { to: '/playlists', key: 'playlists', icon: '≡' },
  { to: '/rules', key: 'rules', icon: '⇄', admin: true },
  { to: '/users', key: 'users', icon: '☺', admin: true },
  { to: '/system', key: 'system', icon: '⚙', admin: true },
];

export function App() {
  const { ready, info, me } = useAuth();
  if (!ready) return <Loading />;
  if (info?.setupRequired) {
    return (
      <Routes>
        <Route path="*" element={<SetupPage />} />
      </Routes>
    );
  }
  if (!me) return <LoginPage />;
  return (
    <Shell>
      <Routes>
        <Route path="/" element={<DashboardPage />} />
        <Route path="/screens" element={<ScreensPage />} />
        <Route path="/content" element={<ContentPage />} />
        <Route path="/playlists" element={<PlaylistsPage />} />
        <Route path="/playlists/:id" element={<PlaylistEditorPage />} />
        {me.role === 'admin' && (
          <>
            <Route path="/recorders" element={<RecordersPage />} />
            <Route path="/cameras" element={<CamerasPage />} />
            <Route path="/cameras/:id/zones" element={<ZoneEditorPage />} />
            <Route path="/rules" element={<RulesPage />} />
            <Route path="/users" element={<UsersPage />} />
            <Route path="/system" element={<SystemPage />} />
          </>
        )}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Shell>
  );
}

function Shell({ children }: { children: ReactNode }) {
  const { t, lang, setLang } = useI18n();
  const { info, me, logout, isAdmin } = useAuth();
  const [menuOpen, setMenuOpen] = useState(false);
  const [pwOpen, setPwOpen] = useState(false);

  return (
    <div className="flex min-h-screen">
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-60 flex-col bg-slate-900 text-slate-300 transition-transform md:translate-x-0 ${
          menuOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex items-center gap-3 px-5 py-5">
          {info?.logoUrl ? (
            <img
              src={info.logoUrl}
              alt=""
              className="h-9 w-9 rounded bg-white object-contain p-0.5"
            />
          ) : (
            <div className="flex h-9 w-9 items-center justify-center rounded bg-brand font-bold text-white">
              {info?.productName.slice(0, 1)}
            </div>
          )}
          <div className="min-w-0">
            <div className="truncate font-semibold text-white">{info?.productName}</div>
            <div className="truncate text-xs text-slate-400">{info?.siteName}</div>
          </div>
        </div>
        <nav className="flex-1 space-y-0.5 overflow-y-auto px-3">
          {NAV.filter((n) => !n.admin || isAdmin).map((n) => (
            <NavLink
              key={n.to}
              to={n.to}
              end={n.to === '/'}
              onClick={() => setMenuOpen(false)}
              className={({ isActive }) =>
                `flex items-center gap-3 rounded-md px-3 py-2 text-sm ${isActive ? 'bg-brand text-white' : 'hover:bg-slate-800 hover:text-white'}`
              }
            >
              <span className="w-4 text-center">{n.icon}</span>
              {t(`nav.${n.key}`)}
            </NavLink>
          ))}
        </nav>
        <div className="space-y-2 border-t border-slate-800 p-4 text-sm">
          <div className="truncate text-slate-400">
            {me?.displayName || me?.username} · {t(`roles.${me?.role}`)}
          </div>
          <div className="flex items-center gap-2">
            <select
              value={lang}
              onChange={(e) => setLang(e.target.value as Lang)}
              className="rounded bg-slate-800 px-2 py-1 text-xs text-slate-200"
            >
              <option value="es">ES</option>
              <option value="en">EN</option>
            </select>
            <button className="text-xs hover:text-white" onClick={() => setPwOpen(true)}>
              {t('nav.changePassword')}
            </button>
          </div>
          <button className="text-xs text-slate-400 hover:text-white" onClick={() => void logout()}>
            {t('nav.logout')} →
          </button>
          <div className="text-[10px] text-slate-600">v{info?.version}</div>
        </div>
      </aside>
      {menuOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/40 md:hidden"
          onClick={() => setMenuOpen(false)}
        />
      )}
      <main className="min-w-0 flex-1 md:ml-60">
        <div className="sticky top-0 z-20 flex items-center gap-3 border-b border-slate-200 bg-white px-4 py-3 md:hidden">
          <button onClick={() => setMenuOpen(true)} className="text-xl">
            ☰
          </button>
          <span className="font-semibold">{info?.productName}</span>
        </div>
        <div className="mx-auto max-w-7xl p-4 md:p-8">{children}</div>
      </main>
      <PasswordModal open={pwOpen} onClose={() => setPwOpen(false)} />
    </div>
  );
}

function PasswordModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useI18n();
  const { busy, run } = useAction();
  const [f, setF] = useState({ current: '', password: '', confirm: '' });
  const mismatch = f.confirm.length > 0 && f.password !== f.confirm;
  const submit = async () => {
    const ok = await run(
      () => api.put('/api/auth/password', { current: f.current, password: f.password }),
      t('password.changed'),
    );
    if (ok) {
      setF({ current: '', password: '', confirm: '' });
      onClose();
    }
  };
  return (
    <Modal
      open={open}
      title={t('password.title')}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={!f.current || f.password.length < 8 || mismatch}
            onClick={submit}
          >
            {t('common.save')}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label={t('password.current')}>
          <input
            type="password"
            className="input"
            value={f.current}
            onChange={(e) => setF({ ...f, current: e.target.value })}
          />
        </Field>
        <Field label={t('password.new')} hint={t('setup.passwordShort')}>
          <input
            type="password"
            className="input"
            value={f.password}
            onChange={(e) => setF({ ...f, password: e.target.value })}
          />
        </Field>
        <Field
          label={t('password.confirm')}
          hint={mismatch ? t('setup.passwordMismatch') : undefined}
        >
          <input
            type="password"
            className="input"
            value={f.confirm}
            onChange={(e) => setF({ ...f, confirm: e.target.value })}
          />
        </Field>
      </div>
    </Modal>
  );
}
