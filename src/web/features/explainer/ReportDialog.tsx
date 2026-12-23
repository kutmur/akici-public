import * as Dialog from "@radix-ui/react-dialog";
import { useState } from "react";
import { toast } from "sonner";
import type { ReportReasonCode, ReportRequest } from "../../../shared/contracts";
import {
  BTN_GHOST,
  BTN_PRIMARY,
  DIALOG_CONTENT,
  DIALOG_OVERLAY,
  GHOST_STYLE,
  INPUT_CLASS,
  PRIMARY_STYLE,
} from "../../components/ui";
import type { MessageKey } from "../../i18n";
import { isApiFailure, reportExplainer } from "../../api/client";
import { useI18n } from "../../state/prefs";
import { useConfig } from "../../auth/config";
import { useTurnstile } from "../../lib/turnstile";
import {
  isReportReason,
  normalizeDetail,
  REPORT_DETAIL_MAX,
  REPORT_REASONS,
  reasonKey,
  reportErrorKey,
} from "./report";

function ReportForm({ slug, onClose }: { slug: string; onClose: () => void }) {
  const { t } = useI18n();
  const [reason, setReason] = useState<ReportReasonCode>("spam");
  const [detail, setDetail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const { turnstileSiteKey } = useConfig();
  const turnstile = useTurnstile(turnstileSiteKey, "report");

  const submit = async () => {
    const d = normalizeDetail(detail);
    if (d === null) return setError("report.error.tooLong");
    const challenge = turnstile.token();
    if (!challenge) return setError("err.TURNSTILE_PENDING");
    setBusy(true);
    setError(null);
    const body: ReportRequest = d === undefined ? { reason } : { reason, detail: d };
    try {
      await reportExplainer(slug, body, { turnstileToken: challenge });
      toast.success(t("report.sent"));
      onClose();
    } catch (e) {
      setError(isApiFailure(e) ? reportErrorKey(e.status, e.code) : "report.error.generic");
    } finally {
      turnstile.refresh();
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <Dialog.Title className="text-[24px]" style={{ fontFamily: "'Instrument Serif', serif" }}>
        {t("report.title")}
      </Dialog.Title>
      <Dialog.Description className="sr-only">{t("report.title")}</Dialog.Description>
      <label className="flex flex-col gap-1.5 text-[14px]">
        {t("report.reasonLabel")}
        <select
          data-testid="report-reason"
          value={reason}
          onChange={(e) => isReportReason(e.target.value) && setReason(e.target.value)}
          className={INPUT_CLASS}
          style={{ borderColor: GHOST_STYLE.borderColor, background: "var(--ink-1)" }}
        >
          {REPORT_REASONS.map((r) => (
            <option key={r} value={r}>
              {t(reasonKey(r))}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1.5 text-[14px]">
        {t("report.detailLabel")}
        <textarea
          data-testid="report-detail"
          value={detail}
          maxLength={REPORT_DETAIL_MAX}
          rows={4}
          onChange={(e) => setDetail(e.target.value)}
          className="w-full rounded-xl border bg-transparent px-4 py-3 text-[15px] outline-none focus-visible:ring-2 focus-visible:ring-[var(--ember)]"
          style={{ borderColor: GHOST_STYLE.borderColor }}
        />
        <span className="font-mono text-[11px] opacity-60">{t("report.detailHint", { n: REPORT_DETAIL_MAX })}</span>
      </label>
      <div ref={turnstile.containerRef} data-testid="report-turnstile" className="empty:hidden" />
      {error && (
        <p role="alert" data-testid="report-error" className="text-[14px]">
          {t(error)}
        </p>
      )}
      <div className="flex justify-end gap-3">
        <Dialog.Close className={BTN_GHOST} style={GHOST_STYLE} type="button">
          {t("report.cancel")}
        </Dialog.Close>
        <button
          type="button"
          data-testid="report-submit"
          disabled={busy}
          onClick={() => void submit()}
          className={BTN_PRIMARY}
          style={PRIMARY_STYLE}
        >
          {t("report.submit")}
        </button>
      </div>
    </div>
  );
}

export function ReportDialog({
  slug,
  open,
  onOpenChange,
}: {
  slug: string;
  open: boolean;
  onOpenChange(o: boolean): void;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className={DIALOG_OVERLAY} />
        <Dialog.Content data-testid="report-dialog" className={DIALOG_CONTENT} style={{ color: "var(--bone)" }}>
          <ReportForm slug={slug} onClose={() => onOpenChange(false)} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
