import type { JobModerationStatus, JobVisibility } from "../../../shared/contracts";
import type { MessageKey } from "../../i18n";

export function visibilityKey(v: JobVisibility): MessageKey {
  return `mine.visibility.${v}`;
}

export function moderationKey(m: JobModerationStatus): MessageKey | null {
  if (m === "pending") return "mine.moderation.pending";
  if (m === "flagged") return "mine.moderation.flagged";
  return null;
}

export function moderationReasonKey(item: {
  moderationStatus: JobModerationStatus;
  moderationReason?: "pii";
}): MessageKey | null {
  return item.moderationStatus === "flagged" && item.moderationReason === "pii" ? "mine.moderation.pii" : null;
}

export function statusKey(s: string): MessageKey {
  if (s === "ready") return "mine.status.ready";
  if (s === "failed") return "mine.status.failed";
  if (s === "cancelled") return "mine.status.cancelled";
  return "mine.status.running";
}

export function isTerminal(s: string): boolean {
  return s === "ready" || s === "failed" || s === "cancelled";
}
