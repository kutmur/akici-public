import { useI18n } from "../state/prefs";
import type { Lang } from "../i18n";

const LANGS: Lang[] = ["tr", "en"];

export function LangSwitch() {
  const { lang, setLang, t } = useI18n();
  return (
    <div role="group" className="glass flex items-center p-0.5" style={{ ["--glass-radius" as string]: "999px" }}>
      {LANGS.map((l) => (
        <button
          key={l}
          type="button"
          aria-pressed={lang === l}
          onClick={() => setLang(l)}
          className="font-mono relative z-[2] cursor-pointer rounded-full px-2.5 py-1.5"
          style={{
            background: lang === l ? "var(--hairline)" : "transparent",
            color: lang === l ? "var(--bone)" : "var(--muted)",
            letterSpacing: "0.06em",
          }}
        >
          {t(l === "tr" ? "lang.tr" : "lang.en")}
        </button>
      ))}
    </div>
  );
}
