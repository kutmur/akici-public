import { useI18n } from "../state/prefs";

export function PagedRetry({ onRetry }: { onRetry: () => void }) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      data-testid="paged-retry"
      onClick={onRetry}
      className="mt-3 inline-flex h-10 items-center rounded-full px-5 text-[14px] outline-none focus-visible:ring-2 focus-visible:ring-[var(--ember)]"
      style={{ border: "1px solid var(--hairline-strong, rgba(255,255,255,0.18))", color: "var(--bone)" }}
    >
      {t("paged.retry")}
    </button>
  );
}
