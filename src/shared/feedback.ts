import type { FeedbackRequest } from "./contracts";

export const FEEDBACK_TAGS = ["accuracy", "clarity", "visuals", "voice", "length", "relevance"] as const;

export type FeedbackTag = (typeof FEEDBACK_TAGS)[number];

export const FEEDBACK_MAX_COMMENT = 1000;
export const FEEDBACK_MIN_PLAYED_S = 30;
export const FEEDBACK_MIN_PLAYED_FRACTION = 0.5;

export function feedbackThresholdS(durationS: number): number {
  return Math.min(FEEDBACK_MIN_PLAYED_S, FEEDBACK_MIN_PLAYED_FRACTION * durationS);
}

export type FeedbackValidation = { ok: true; value: FeedbackRequest } | { ok: false; error: string };

function isFeedbackTag(v: unknown): v is FeedbackTag {
  return typeof v === "string" && (FEEDBACK_TAGS as readonly string[]).includes(v);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isStripped(c: number): boolean {
  if (c === 0x09 || c === 0x0a) return false;
  if (c < 0x20 || (c >= 0x7f && c <= 0x9f)) return true;
  if (c >= 0x200b && c <= 0x200f) return true;
  if (c >= 0x202a && c <= 0x202e) return true;
  if (c === 0x2028 || c === 0x2029) return true;
  if (c >= 0x2066 && c <= 0x2069) return true;
  return c === 0xfeff;
}

export function stripControl(s: string): string {
  let out = "";
  for (const ch of s.replace(/\r\n/g, "\n")) {
    if (!isStripped(ch.codePointAt(0) ?? 0)) out += ch;
  }
  return out;
}

export function validateFeedback(input: unknown): FeedbackValidation {
  if (!isRecord(input)) return { ok: false, error: "body must be an object" };
  const { rating, tags, comment } = input;
  if (typeof rating !== "number" || !Number.isInteger(rating) || rating < 0 || rating > 10) {
    return { ok: false, error: "rating must be an integer between 0 and 10" };
  }
  const value: FeedbackRequest = { rating };
  if (tags !== undefined) {
    if (!Array.isArray(tags)) return { ok: false, error: "tags must be an array" };
    const seen = new Set<FeedbackTag>();
    for (const t of tags as unknown[]) {
      if (!isFeedbackTag(t)) return { ok: false, error: "tags contains an unknown tag" };
      if (seen.has(t)) return { ok: false, error: "tags must be unique" };
      seen.add(t);
    }
    value.tags = [...seen];
  }
  if (comment !== undefined && comment !== null) {
    if (typeof comment !== "string") return { ok: false, error: "comment must be a string" };
    const clean = stripControl(comment).trim();
    if (clean.length > FEEDBACK_MAX_COMMENT) {
      return { ok: false, error: `comment must be at most ${FEEDBACK_MAX_COMMENT} characters` };
    }
    value.comment = clean === "" ? null : clean;
  } else if (comment === null) {
    value.comment = null;
  }
  return { ok: true, value };
}
