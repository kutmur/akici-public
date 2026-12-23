import { useI18n } from "../state/prefs";

export function BannedScreen() {
  const { t } = useI18n();
  return (
    <section
      data-testid="banned-screen"
      className="flex min-h-[60svh] flex-col items-center justify-center px-4 text-center"
      style={{ color: "var(--bone)" }}
    >
      <h1 className="mb-3 text-[32px]" style={{ fontFamily: "'Instrument Serif', serif" }}>
        {t("auth.banned.title")}
      </h1>
      <p className="text-[15px] opacity-80">{t("auth.banned.body")}</p>
    </section>
  );
}
