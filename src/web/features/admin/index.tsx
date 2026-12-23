import { toast } from "sonner";
import { useState } from "react";
import type { AdminReportItem } from "../../../shared/contracts";
import { BTN_GHOST, GHOST_STYLE } from "../../components/ui";
import { adminJobAction, getAdminReports, type AdminAction } from "../../api/client";
import { isoToMs } from "../../lib/paging";
import { usePaged } from "../../lib/use-paged";
import { PagedRetry } from "../../components/PagedRetry";
import { useSentinel } from "../../lib/use-sentinel";
import { useMe } from "../../state/me";
import { useI18n } from "../../state/prefs";
import { relativeDate } from "../library/format";
import { CreditsPanel } from "./credits";
import { QuotaPanel } from "./quota";
import { AdminDeleteDialog } from "./DeleteDialog";
import { visibilityKey } from "../mine/status";

const loadReports = (p: { cursor: string | null }) => getAdminReports(p);

function Row({ item, onAct, onDeleted }: { item: AdminReportItem; onAct(a: AdminAction): void; onDeleted(): void }) {
  const { lang, t } = useI18n();
  const [deleting, setDeleting] = useState(false);
  return (
    <li
      data-testid="admin-report"
      data-slug={item.jobSlug}
      className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border px-5 py-4"
      style={{ borderColor: "var(--hairline)", background: "var(--ink-0)" }}
    >
      <div className="min-w-0 flex-1">
        <p className="truncate text-[18px]" style={{ fontFamily: '"Instrument Serif", serif' }}>
          {item.jobTitle ?? t("admin.untitled")}
        </p>
        <p className="mt-1 font-mono text-[12px]" style={{ color: "var(--muted)" }}>
          {t("admin.count", { n: item.reportCount })} | {item.reasons.join(", ")} | {t(visibilityKey(item.visibility))}{" "}
          | {relativeDate(isoToMs(item.latestAt), Date.now(), lang, t("library.justNow"))}
        </p>
      </div>
      <div className="flex gap-2">
        <button
          type="button"
          data-testid="admin-hide"
          onClick={() => onAct("hide")}
          className={BTN_GHOST}
          style={GHOST_STYLE}
        >
          {t("admin.hide")}
        </button>
        <button
          type="button"
          data-testid="admin-delete"
          onClick={() => setDeleting(true)}
          className={BTN_GHOST}
          style={{ borderColor: "var(--ember)" }}
        >
          {t("admin.delete")}
        </button>
        <button
          type="button"
          data-testid="admin-restore"
          onClick={() => onAct("restore")}
          className={BTN_GHOST}
          style={GHOST_STYLE}
        >
          {t("admin.restore")}
        </button>
        {item.ownerId !== null && (
          <button
            type="button"
            data-testid="admin-ban"
            onClick={() => onAct("ban-owner")}
            className={BTN_GHOST}
            style={{ borderColor: "var(--ember)" }}
          >
            {t("admin.banOwner")}
          </button>
        )}
      </div>
      <AdminDeleteDialog slug={item.jobSlug} open={deleting} onOpenChange={setDeleting} onDeleted={onDeleted} />
    </li>
  );
}

export function Admin() {
  const { t } = useI18n();
  const { me } = useMe();
  if (me?.user?.role !== "admin") {
    return (
      <p data-testid="admin-forbidden" className="px-8 py-24 text-center" style={{ color: "var(--muted)" }}>
        {t("admin.forbidden")}
      </p>
    );
  }
  return <AdminList />;
}

function AdminList() {
  const { t } = useI18n();
  const list = usePaged<AdminReportItem>(loadReports, "", (i) => i.jobSlug);
  const sentinel = useSentinel<HTMLDivElement>(
    list.loadMore,
    list.hasMore && !list.loading && !list.error,
    list.rearmKey,
  );

  const act = async (item: AdminReportItem, action: AdminAction) => {
    if (action === "ban-owner" && !window.confirm(t("admin.banConfirm"))) return;
    try {
      await adminJobAction(item.jobSlug, action);
      toast.success(t("admin.done"));

      list.remove((i) => i.jobSlug === item.jobSlug);
    } catch {
      toast.error(t("admin.failed"));
    }
  };

  const empty = list.items !== null && list.items.length === 0 && !list.loading && !list.error;
  return (
    <section data-testid="admin" className="mx-auto w-full max-w-[900px] px-6 py-10">
      <h1 style={{ fontFamily: '"Instrument Serif", serif', fontSize: 44, fontWeight: 400 }}>{t("admin.title")}</h1>
      <CreditsPanel />
      <QuotaPanel />
      {list.error && (
        <div>
          <p role="alert" className="mt-6" style={{ color: "var(--muted)" }}>
            {t("admin.error")}
          </p>
          <PagedRetry onRetry={list.retry} />
        </div>
      )}
      {empty && (
        <p data-testid="admin-empty" className="mt-8" style={{ color: "var(--muted)" }}>
          {t("admin.empty")}
        </p>
      )}
      <ul className="mt-8 flex flex-col gap-3">
        {(list.items ?? []).map((item) => (
          <Row
            key={item.jobSlug}
            item={item}
            onAct={(a) => void act(item, a)}
            onDeleted={() => list.remove((i) => i.jobSlug === item.jobSlug)}
          />
        ))}
      </ul>
      <div ref={sentinel} className="h-10" aria-hidden="true" />
    </section>
  );
}
