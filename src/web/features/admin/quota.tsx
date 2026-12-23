import { useCallback, useEffect, useState } from "react";
import type { AdminEvrenQuotaResponse, EvrenQuotaSnapshot } from "../../../shared/contracts";
import { getAdminEvrenQuota } from "../../api/client";
import { BTN_GHOST, GHOST_STYLE } from "../../components/ui";
import { useI18n } from "../../state/prefs";

export const LOW_QUOTA_RATIO = 0.1;

export function isLowQuota(q: EvrenQuotaSnapshot): boolean {
  if (q.dailyRemainingTokens === undefined || q.dailyLimitTokens === undefined || q.dailyLimitTokens <= 0) {
    return false;
  }
  return q.dailyRemainingTokens < q.dailyLimitTokens * LOW_QUOTA_RATIO;
}

export function fetchedLabel(iso: string, lang: string): string {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? iso : new Date(ms).toLocaleString(lang);
}

export function QuotaPanel() {
  const { lang, t } = useI18n();
  const [data, setData] = useState<AdminEvrenQuotaResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    setBusy(true);
    try {
      setData(await getAdminEvrenQuota());
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const fmt = (n: number | undefined): string => (n === undefined ? "-" : n.toLocaleString(lang));
  const q = data?.quota ?? null;

  return (
    <section
      data-testid="admin-quota"
      className="mt-8 rounded-2xl border px-5 py-5"
      style={{ borderColor: "var(--hairline)" }}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 style={{ fontFamily: '"Instrument Serif", serif', fontSize: 28, fontWeight: 400 }}>
          {t("admin.quota.title")}
        </h2>
        <button
          type="button"
          data-testid="admin-quota-refresh"
          disabled={busy}
          onClick={() => void refresh()}
          className={BTN_GHOST}
          style={GHOST_STYLE}
        >
          {t("admin.quota.refresh")}
        </button>
      </div>
      {failed && (
        <p role="alert" data-testid="admin-quota-error" className="mt-4" style={{ color: "var(--muted)" }}>
          {q !== null ? t("admin.quota.stale") : t("admin.quota.loadFailed")}
        </p>
      )}
      {data !== null && !data.configured && (
        <p className="mt-4" style={{ color: "var(--muted)" }}>
          {t("admin.quota.notConfigured")}
        </p>
      )}
      {q !== null && (
        <ul data-testid="admin-quota-values" className="mt-4 flex flex-col gap-1 font-mono text-[13px]">
          <li data-testid="admin-quota-daily">
            {t("admin.quota.daily", { left: fmt(q.dailyRemainingTokens), cap: fmt(q.dailyLimitTokens) })}
          </li>
          <li>
            {t("admin.quota.window", {
              min: fmt(q.windowMinutes),
              used: fmt(q.windowUsedTokens),
              cap: fmt(q.windowCapTokens),
            })}
          </li>
          <li data-testid="admin-quota-concurrency">
            {t("admin.quota.concurrency", { n: fmt(q.concurrentRequests), max: fmt(q.concurrencyLimit) })}
          </li>
          {q.level !== undefined && <li>{t("admin.quota.level", { level: q.level })}</li>}
          <li data-testid="admin-quota-fetched" style={{ color: "var(--muted)" }}>
            {t("admin.quota.fetchedAt", { time: fetchedLabel(q.fetchedAt, lang) })}
          </li>
          {isLowQuota(q) && (
            <li role="status" data-testid="admin-quota-low" style={{ color: "var(--ember)" }}>
              {t("admin.quota.low")}
            </li>
          )}
        </ul>
      )}
    </section>
  );
}
