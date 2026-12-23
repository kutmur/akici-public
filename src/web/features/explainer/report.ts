import type { ReportReasonCode } from "../../../shared/contracts";
import type { MessageKey } from "../../i18n";

export const REPORT_REASONS: readonly ReportReasonCode[] = ["spam", "wrong", "offensive", "privacy", "other"];
export const REPORT_DETAIL_MAX = 1000;

export function reasonKey(r: ReportReasonCode): MessageKey {
  return `report.reason.${r}`;
}

export function isReportReason(v: string): v is ReportReasonCode {
  return (REPORT_REASONS as readonly string[]).includes(v);
}

export function normalizeDetail(raw: string): string | undefined | null {
  const d = raw.trim();
  if (d.length > REPORT_DETAIL_MAX) return null;
  return d === "" ? undefined : d;
}

const PASSTHROUGH_CODES = ["TURNSTILE_FAILED", "EMAIL_UNVERIFIED", "EMAIL_DISPOSABLE"] as const;

export function reportErrorKey(status: number, code: string): MessageKey {
  if (code === "ALREADY_REPORTED" || status === 409) return "report.error.already";
  const passthrough = PASSTHROUGH_CODES.find((c) => c === code);
  if (passthrough) return `err.${passthrough}`;
  if (status === 400) return "report.error.own";
  if (status === 401 || code === "UNAUTHENTICATED") return "report.error.signIn";
  return "report.error.generic";
}
