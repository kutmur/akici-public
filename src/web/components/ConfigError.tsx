import { useI18n } from "../state/prefs";

export function ConfigError() {
  const { t } = useI18n();
  return (
    <div className="flex min-h-screen items-center justify-center px-6" style={{ color: "var(--bone)" }}>
      <div role="alert" data-testid="config-error" className="glass max-w-[480px] p-8">
        <h1 className="mb-3 text-[28px]" style={{ fontFamily: "'Instrument Serif', serif" }}>
          {t("auth.configError.title")}
        </h1>
        <p className="text-[15px] opacity-80">{t("auth.configError.body")}</p>
      </div>
    </div>
  );
}
