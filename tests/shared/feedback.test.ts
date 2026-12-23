import { describe, expect, it } from "vitest";
import {
  FEEDBACK_MAX_COMMENT,
  FEEDBACK_MIN_PLAYED_S,
  FEEDBACK_TAGS,
  stripControl,
  validateFeedback,
} from "../../src/shared/feedback";

describe("validateFeedback", () => {
  it("exposes constants", () => {
    expect([...FEEDBACK_TAGS]).toEqual(["accuracy", "clarity", "visuals", "voice", "length", "relevance"]);
    expect(FEEDBACK_MAX_COMMENT).toBe(1000);
    expect(FEEDBACK_MIN_PLAYED_S).toBe(30);
  });

  it("accepts rating boundaries", () => {
    expect(validateFeedback({ rating: 0 })).toEqual({ ok: true, value: { rating: 0 } });
    expect(validateFeedback({ rating: 10 })).toEqual({ ok: true, value: { rating: 10 } });
  });

  it.each([-1, 11, 7.5, Number.NaN, Infinity, "5", null, undefined])("rejects rating %s", (rating) => {
    expect(validateFeedback({ rating }).ok).toBe(false);
  });

  it("rejects non-object bodies", () => {
    for (const b of [null, undefined, 5, "x", []]) expect(validateFeedback(b).ok).toBe(false);
  });

  it("validates tags", () => {
    expect(validateFeedback({ rating: 5, tags: ["voice", "length"] })).toEqual({
      ok: true,
      value: { rating: 5, tags: ["voice", "length"] },
    });
    expect(validateFeedback({ rating: 5, tags: [] })).toEqual({ ok: true, value: { rating: 5, tags: [] } });
    expect(validateFeedback({ rating: 5, tags: ["voice", "voice"] }).ok).toBe(false);
    expect(validateFeedback({ rating: 5, tags: ["nope"] }).ok).toBe(false);
    expect(validateFeedback({ rating: 5, tags: [1] }).ok).toBe(false);
    expect(validateFeedback({ rating: 5, tags: "voice" }).ok).toBe(false);
  });

  it("normalizes comments", () => {
    expect(validateFeedback({ rating: 5, comment: "  hi  " })).toEqual({
      ok: true,
      value: { rating: 5, comment: "hi" },
    });
    expect(validateFeedback({ rating: 5, comment: "a\u0000b\u0007c\u007fd" })).toEqual({
      ok: true,
      value: { rating: 5, comment: "abcd" },
    });
    expect(validateFeedback({ rating: 5, comment: "   " })).toEqual({ ok: true, value: { rating: 5, comment: null } });
    expect(validateFeedback({ rating: 5, comment: "\u0001\u0002" })).toEqual({
      ok: true,
      value: { rating: 5, comment: null },
    });
    expect(validateFeedback({ rating: 5, comment: null })).toEqual({ ok: true, value: { rating: 5, comment: null } });
    expect(validateFeedback({ rating: 5, comment: 3 }).ok).toBe(false);
  });

  it("enforces the comment length limit after trimming", () => {
    expect(validateFeedback({ rating: 5, comment: "x".repeat(1000) }).ok).toBe(true);
    expect(validateFeedback({ rating: 5, comment: "x".repeat(1001) }).ok).toBe(false);
    expect(validateFeedback({ rating: 5, comment: ` ${"x".repeat(1000)} ` }).ok).toBe(true);
  });
});

describe("stripControl", () => {
  it("preserves newlines and tabs and normalizes CRLF", () => {
    expect(stripControl("a\r\nb\tc\nd")).toBe("a\nb\tc\nd");
  });
  it("strips C0, C1 and lone carriage returns", () => {
    expect(stripControl("a\u0000b\u0007c\u007fd\u0085e\u009ff\rg")).toBe("abcdefg");
  });
  it("strips invisible and bidi formatting characters", () => {
    const bad = ["\u200b", "\u200f", "\u202a", "\u202e", "\u2028", "\u2029", "\u2066", "\u2069", "\ufeff"];
    for (const ch of bad) expect(stripControl(`x${ch}y`), ch.charCodeAt(0).toString(16)).toBe("xy");
  });
  it("keeps ordinary and Turkish text", () => {
    expect(stripControl("\u00c7ok g\u00fczel \u0131\u015f")).toBe("\u00c7ok g\u00fczel \u0131\u015f");
  });
  it("keeps multi-line comments through validation", () => {
    expect(validateFeedback({ rating: 5, comment: " a\r\nb\u200b\tc " })).toEqual({
      ok: true,
      value: { rating: 5, comment: "a\nb\tc" },
    });
  });
});
