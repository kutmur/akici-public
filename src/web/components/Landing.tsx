import { useAuthApi } from "../auth/context";
import { useI18n } from "../state/prefs";
import { BTN_PRIMARY, PRIMARY_STYLE } from "./ui";

export function Landing() {
  const { t } = useI18n();
  const auth = useAuthApi();
  return (
    <section
      data-testid="landing"
      className="flex min-h-[70svh] flex-col items-center justify-center px-4 text-center"
      style={{ color: "var(--bone)" }}
    >
      <h1
        className="mb-6 max-w-[900px] text-[44px] leading-[1.02] tracking-[-0.035em] sm:text-[60px]"
        style={{ fontFamily: "'Instrument Serif', serif", fontWeight: 400 }}
      >
        {t("landing.title")}
      </h1>
      <p className="mb-8 max-w-[560px] text-[17px] leading-relaxed opacity-80">{t("landing.pitch")}</p>
      <button
        type="button"
        data-testid="sign-in"
        onClick={() => auth.signIn()}
        className={BTN_PRIMARY}
        style={PRIMARY_STYLE}
      >
        {t("auth.signIn")}
      </button>
      <p className="font-mono mt-6 text-[12px] opacity-60">{t("landing.note")}</p>
    </section>
  );
}
