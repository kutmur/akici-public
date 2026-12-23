import { describe, expect, it } from "vitest";
import { ApiFailure, parseApiFailure, parseRetryAfter } from "../../../src/web/lib/failure";
import { noticeForCode, noticeForError } from "../../../src/web/features/composer/errors";

describe("parseApiFailure", () => {
  it("parses the error envelope", () => {
    const f = parseApiFailure(403, { error: { code: "INSUFFICIENT_CREDITS", message: "no", kind: "system" } });
    expect(f).toBeInstanceOf(ApiFailure);
    expect(f).toMatchObject({ status: 403, code: "INSUFFICIENT_CREDITS", message: "no", kind: "system" });
    expect(f.retryAfterSec).toBeUndefined();
  });
  it("reads Retry-After from the header, falling back to the body", () => {
    expect(parseApiFailure(429, { error: { code: "RATE_LIMITED", message: "" } }, "90").retryAfterSec).toBe(90);
    expect(
      parseApiFailure(429, { error: { code: "RATE_LIMITED", message: "", retryAfterSec: 12.2 } }).retryAfterSec,
    ).toBe(13);
  });
  it("falls back for an unparseable body", () => {
    expect(parseApiFailure(502, undefined)).toMatchObject({ status: 502, code: "HTTP_502", message: "" });
    expect(parseApiFailure(400, { error: { code: 5 } }).code).toBe("HTTP_400");
  });
  it("ignores unknown kinds and bad Retry-After", () => {
    expect(parseApiFailure(403, { error: { code: "X", kind: "weird" } }).kind).toBeUndefined();
    expect(parseRetryAfter("soon")).toBeUndefined();
    expect(parseRetryAfter("-3")).toBeUndefined();
    expect(parseRetryAfter(null)).toBeUndefined();
  });
});

describe("composer notices", () => {
  it("maps the system quota", () => {
    expect(noticeForCode("INSUFFICIENT_CREDITS")).toEqual({
      key: "err.INSUFFICIENT_CREDITS.system",
      needsSignIn: false,
    });
  });
  it("maps the USD cap and the voice (CR) cap to different messages", () => {
    const usd = parseApiFailure(503, { error: { code: "CAPACITY_EXHAUSTED", message: "x", capacity: "usd" } });
    expect(usd.capacity).toBe("usd");
    expect(noticeForError(usd)).toMatchObject({ key: "err.CAPACITY_EXHAUSTED" });
    const cr = parseApiFailure(503, { error: { code: "CAPACITY_EXHAUSTED", message: "x", capacity: "cr" } });
    expect(cr.capacity).toBe("cr");
    expect(noticeForError(cr)).toMatchObject({ key: "err.CAPACITY_EXHAUSTED.voice" });
    expect(parseApiFailure(503, { error: { code: "CAPACITY_EXHAUSTED", capacity: "other" } }).capacity).toBeUndefined();
  });
  it("maps a full queue to the busy message", () => {
    expect(noticeForCode("QUEUE_FULL")).toMatchObject({ key: "err.QUEUE_FULL", needsSignIn: false });
    expect(noticeForCode("JOB_IN_PROGRESS")).toMatchObject({ key: "err.JOB_IN_PROGRESS", needsSignIn: false });
    expect(noticeForError(parseApiFailure(429, { error: { code: "QUEUE_FULL", message: "x" } })).key).toBe(
      "err.QUEUE_FULL",
    );
  });
  it("maps a network failure to its own message in both languages", async () => {
    const { ApiError } = await import("../../../src/web/api/client");
    const { dictionaries } = await import("../../../src/web/i18n");
    const notice = noticeForError(new ApiError(0, "NETWORK", "offline"));
    expect(notice).toMatchObject({ key: "err.NETWORK", needsSignIn: false });
    expect(noticeForCode("NETWORK").key).toBe("err.NETWORK");
    expect(dictionaries.tr["err.NETWORK"]).toBeTruthy();
    expect(dictionaries.en["err.NETWORK"]).toBeTruthy();
    expect(noticeForError(new ApiError(200, "BAD_RESPONSE", "x")).key).toBe("err.generic");
  });
  it("shows the retry time for 429", () => {
    expect(noticeForCode("RATE_LIMITED", { retryAfterSec: 125 })).toMatchObject({
      key: "err.RATE_LIMITED",
      vars: { n: 3 },
    });
    expect(noticeForCode("RATE_LIMITED").key).toBe("err.RATE_LIMITED.nowait");
  });
  it("flags sign-in, content policy and unknown codes", async () => {
    const { dictionaries } = await import("../../../src/web/i18n");
    expect(noticeForCode("UNAUTHENTICATED").needsSignIn).toBe(true);
    expect(noticeForCode("PROMPT_REJECTED").key).toBe("err.PROMPT_REJECTED");
    for (const code of ["MODERATION_UNAVAILABLE", "EMAIL_UNVERIFIED", "EMAIL_DISPOSABLE"] as const) {
      const key = noticeForCode(code).key;
      expect(key).toBe(`err.${code}`);
      expect(dictionaries.tr[key]).toBeTruthy();
      expect(dictionaries.en[key]).toBeTruthy();
    }
    expect(dictionaries.tr["err.MODERATION_UNAVAILABLE"]).toBe(
      "\u0130\u00e7erik denetimi \u015fu an yap\u0131lam\u0131yor, birazdan tekrar dene.",
    );
    expect(noticeForError(new Error("x")).key).toBe("err.generic");
    expect(noticeForError(parseApiFailure(500, undefined)).key).toBe("err.generic");
  });
});
