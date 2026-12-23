import type { MessageKey } from "../../i18n";
import { retryMinutes } from "../../lib/quota";
import { isApiFailure, type CapacityName } from "../../lib/failure";

export interface ComposerNotice {
  key: MessageKey;
  vars?: Record<string, number>;

  needsSignIn: boolean;
}

const BASE = { needsSignIn: false };

export function noticeForCode(
  code: string,
  opts: { retryAfterSec?: number; capacity?: CapacityName } = {},
): ComposerNotice {
  switch (code) {
    case "UNAUTHENTICATED":
      return { ...BASE, key: "err.UNAUTHENTICATED", needsSignIn: true };
    case "BANNED":
    case "TERMS_REQUIRED":
    case "TURNSTILE_FAILED":
    case "PROMPT_REJECTED":
    case "AUTH_UNAVAILABLE":
    case "GEMINI_CAPACITY_REACHED":
    case "MODERATION_UNAVAILABLE":
    case "EMAIL_UNVERIFIED":
    case "EMAIL_DISPOSABLE":
      return { ...BASE, key: `err.${code}` };
    case "RATE_LIMITED": {
      const n = retryMinutes(opts.retryAfterSec);
      return n === undefined
        ? { ...BASE, key: "err.RATE_LIMITED.nowait" }
        : { ...BASE, key: "err.RATE_LIMITED", vars: { n } };
    }
    case "INSUFFICIENT_CREDITS":
      return { ...BASE, key: "err.INSUFFICIENT_CREDITS.system" };
    case "CAPACITY_EXHAUSTED":
      return opts.capacity === "cr"
        ? { ...BASE, key: "err.CAPACITY_EXHAUSTED.voice" }
        : { ...BASE, key: "err.CAPACITY_EXHAUSTED" };
    case "NETWORK":
      return { ...BASE, key: "err.NETWORK" };
    case "QUEUE_FULL":
    case "SERVICE_BUSY":
      return { ...BASE, key: "err.QUEUE_FULL" };
    case "JOB_IN_PROGRESS":
      return { ...BASE, key: "err.JOB_IN_PROGRESS" };
    default:
      return { ...BASE, key: "err.generic" };
  }
}

export function failedJobKey(code: string | undefined): MessageKey {
  switch (code) {
    case "INTERRUPTED":
      return "gen.interrupted";
    case "CAPACITY_EXHAUSTED":
      return "err.CAPACITY_EXHAUSTED";
    case "SERVICE_CAPACITY_EXHAUSTED":
      return "err.CAPACITY_EXHAUSTED.service";
    case "GEMINI_CAPACITY_REACHED":
      return "gen.geminiCapped";
    default:
      return "gen.failed";
  }
}

export function noticeForError(e: unknown): ComposerNotice {
  if (isApiFailure(e)) return noticeForCode(e.code, { retryAfterSec: e.retryAfterSec, capacity: e.capacity });
  return noticeForCode("");
}
