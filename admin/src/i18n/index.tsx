import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import en from './en';
import es, { type Dict } from './es';
import { ApiError } from '../api';

export type Lang = 'es' | 'en';
const dicts: Record<Lang, Dict> = { es, en };

type Vars = Record<string, string | number>;

function lookup(dict: unknown, key: string): unknown {
  return key
    .split('.')
    .reduce<unknown>(
      (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
      dict,
    );
}

function interpolate(s: string, vars?: Vars) {
  if (!vars) return s;
  return s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
}

interface I18nCtx {
  lang: Lang;
  setLang: (l: Lang) => void;
  t: (key: string, vars?: Vars) => string;
  list: (key: string) => string[];
  errorText: (e: unknown) => string;
}

const Ctx = createContext<I18nCtx | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(() => {
    try {
      const s = localStorage.getItem('vigicast.lang');
      if (s === 'es' || s === 'en') return s;
    } catch {
      /* ignore */
    }
    return navigator.language.startsWith('en') ? 'en' : 'es';
  });

  const setLang = useCallback((l: Lang) => {
    setLangState(l);
    document.documentElement.lang = l;
    try {
      localStorage.setItem('vigicast.lang', l);
    } catch {
      /* ignore */
    }
  }, []);

  const t = useCallback(
    (key: string, vars?: Vars) => {
      const v = lookup(dicts[lang], key) ?? lookup(dicts.es, key);
      return typeof v === 'string' ? interpolate(v, vars) : key;
    },
    [lang],
  );

  const list = useCallback(
    (key: string) => {
      const v = lookup(dicts[lang], key);
      return Array.isArray(v) ? (v as string[]) : [];
    },
    [lang],
  );

  const errorText = useCallback(
    (e: unknown) => {
      if (e instanceof ApiError) {
        const k = `errors.${e.code}`;
        const tr = t(k);
        if (tr !== k) return tr;
        if (e.code === 'validation' && Array.isArray(e.details)) {
          const first = (e.details as { message?: string; path?: string[] }[])[0];
          const msgKey = `errors.${first?.message}`;
          const m = t(msgKey);
          return `${t('errors.validation')}: ${m !== msgKey ? m : `${first?.path?.join('.')} ${first?.message ?? ''}`}`;
        }
        return e.message && e.message !== e.code ? e.message : t('errors.generic');
      }
      return e instanceof Error ? e.message : t('errors.generic');
    },
    [t],
  );

  const value = useMemo(
    () => ({ lang, setLang, t, list, errorText }),
    [lang, setLang, t, list, errorText],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useI18n() {
  const c = useContext(Ctx);
  if (!c) throw new Error('I18nProvider missing');
  return c;
}
