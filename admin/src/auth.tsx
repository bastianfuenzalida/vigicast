import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, type Me, type PublicInfo } from './api';
import { useI18n } from './i18n';

interface AuthCtx {
  info: PublicInfo | null;
  me: Me | null;
  ready: boolean;
  isAdmin: boolean;
  refresh: () => Promise<void>;
  setMe: (m: Me | null) => void;
  logout: () => Promise<void>;
}

const Ctx = createContext<AuthCtx | null>(null);

export function applyBrandColors(primary?: string, accent?: string) {
  const s = document.documentElement.style;
  if (primary) s.setProperty('--brand', primary);
  if (accent) s.setProperty('--brand-accent', accent);
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const { setLang } = useI18n();
  const [info, setInfo] = useState<PublicInfo | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [ready, setReady] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const i = await api.get<PublicInfo>('/api/public/info');
      setInfo(i);
      applyBrandColors(i.primaryColor, i.accentColor);
      document.title = `${i.productName} · ${i.siteName}`;
      let stored: string | null = null;
      try {
        stored = localStorage.getItem('vigicast.lang');
      } catch {
        /* ignore */
      }
      if (!stored) setLang(i.language);
      if (!i.setupRequired) {
        try {
          setMe(await api.get<Me>('/api/auth/me'));
        } catch {
          setMe(null);
        }
      }
    } finally {
      setReady(true);
    }
  }, [setLang]);

  useEffect(() => {
    void refresh();
    const onUnauth = () => setMe(null);
    window.addEventListener('vigicast:unauthorized', onUnauth);
    return () => window.removeEventListener('vigicast:unauthorized', onUnauth);
  }, [refresh]);

  const logout = useCallback(async () => {
    await api.post('/api/auth/logout').catch(() => undefined);
    setMe(null);
  }, []);

  return (
    <Ctx.Provider
      value={{ info, me, ready, isAdmin: me?.role === 'admin', refresh, setMe, logout }}
    >
      {children}
    </Ctx.Provider>
  );
}

export function useAuth() {
  const c = useContext(Ctx);
  if (!c) throw new Error('AuthProvider missing');
  return c;
}
