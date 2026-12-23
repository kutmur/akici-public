import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { translate, type Lang, type MessageKey } from "../i18n";

export type Theme = "dark" | "light";

interface PrefsValue {
  lang: Lang;
  theme: Theme;
  setLang(l: Lang): void;
  toggle(): void;
}

const Ctx = createContext<PrefsValue | null>(null);

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(key: string, v: string): void {
  try {
    localStorage.setItem(key, v);
  } catch {}
}

export function PrefsProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(() => (read("akici.lang") === "en" ? "en" : "tr"));
  const [theme, setTheme] = useState<Theme>(() => (read("akici.theme") === "light" ? "light" : "dark"));

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.lang = lang;
  }, [theme, lang]);

  const setLang = useCallback((l: Lang) => {
    setLangState(l);
    write("akici.lang", l);
  }, []);
  const toggle = useCallback(() => {
    setTheme((t) => {
      const n: Theme = t === "dark" ? "light" : "dark";
      write("akici.theme", n);
      return n;
    });
  }, []);

  const value = useMemo(() => ({ lang, theme, setLang, toggle }), [lang, theme, setLang, toggle]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

function usePrefs(): PrefsValue {
  const v = useContext(Ctx);
  if (!v) throw new Error("PrefsProvider missing");
  return v;
}

export function useI18n(): {
  lang: Lang;
  setLang(l: Lang): void;
  t(key: MessageKey, vars?: Record<string, string | number>): string;
} {
  const { lang, setLang } = usePrefs();
  const t = useCallback(
    (key: MessageKey, vars?: Record<string, string | number>) => translate(lang, key, vars),
    [lang],
  );
  return { lang, setLang, t };
}

export function useTheme(): { theme: Theme; toggle(): void } {
  const { theme, toggle } = usePrefs();
  return { theme, toggle };
}
