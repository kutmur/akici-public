import { describe, expect, it } from "vitest";
import { dictionaries } from "../../../src/web/i18n";
import {
  isReportReason,
  normalizeDetail,
  REPORT_DETAIL_MAX,
  REPORT_REASONS,
  reasonKey,
  reportErrorKey,
} from "../../../src/web/features/explainer/report";
import { interpretCreate, playHref } from "../../../src/web/features/composer/cache";
import { moderationKey, isTerminal } from "../../../src/web/features/mine/status";

describe("report", () => {
  it("has the five reasons, all translated", () => {
    expect(REPORT_REASONS).toEqual(["spam", "wrong", "offensive", "privacy", "other"]);
    for (const r of REPORT_REASONS) {
      expect(dictionaries.tr[reasonKey(r)]).toBeTruthy();
      expect(dictionaries.en[reasonKey(r)]).toBeTruthy();
    }
    expect(isReportReason("spam")).toBe(true);
    expect(isReportReason("x")).toBe(false);
  });
  it("normalizes the detail", () => {
    expect(normalizeDetail("   ")).toBeUndefined();
    expect(normalizeDetail(" hi ")).toBe("hi");
    expect(normalizeDetail("a".repeat(REPORT_DETAIL_MAX))).toHaveLength(REPORT_DETAIL_MAX);
    expect(normalizeDetail("a".repeat(REPORT_DETAIL_MAX + 1))).toBeNull();
  });
  it("maps failures to messages", () => {
    expect(reportErrorKey(409, "ALREADY_REPORTED")).toBe("report.error.already");
    expect(reportErrorKey(400, "BAD_REQUEST")).toBe("report.error.own");
    expect(reportErrorKey(401, "UNAUTHENTICATED")).toBe("report.error.signIn");
    expect(reportErrorKey(500, "X")).toBe("report.error.generic");
    expect(reportErrorKey(403, "TURNSTILE_FAILED")).toBe("err.TURNSTILE_FAILED");
    expect(reportErrorKey(403, "EMAIL_UNVERIFIED")).toBe("err.EMAIL_UNVERIFIED");
    expect(reportErrorKey(403, "EMAIL_DISPOSABLE")).toBe("err.EMAIL_DISPOSABLE");
  });
});

describe("composer cache responses", () => {
  it("recognizes a hit, a voice job and a plain job", () => {
    expect(interpretCreate({ cached: true, cacheMode: "hit", slug: "abc" })).toEqual({ kind: "hit", slug: "abc" });
    expect(interpretCreate({ job: { id: "j" }, cached: true, cacheMode: "voice", slug: "abc" })).toEqual({
      kind: "job",
      job: { id: "j" },
      slug: "abc",
    });
    expect(interpretCreate({ job: { id: "j" } })).toEqual({ kind: "job", job: { id: "j" }, slug: null });
    expect(interpretCreate({ cacheMode: "hit", slug: "../x" })).toEqual({ kind: "invalid" });
    expect(interpretCreate(null)).toEqual({ kind: "invalid" });
  });
  it("links to the public page when the slug is known", () => {
    expect(playHref("abc")).toBe("/a/abc");
    expect(playHref(null)).toBeNull();
  });
});

describe("mine and admin helpers", () => {
  it("shows moderation badges only for pending/flagged", () => {
    expect(moderationKey("pending")).toBe("mine.moderation.pending");
    expect(moderationKey("flagged")).toBe("mine.moderation.flagged");
    expect(moderationKey("passed")).toBeNull();
    expect(isTerminal("ready")).toBe(true);
    expect(isTerminal("script")).toBe(false);
  });
});

describe("i18n parity", () => {
  it("tr and en share the same keys", () => {
    expect(Object.keys(dictionaries.en).sort()).toEqual(Object.keys(dictionaries.tr).sort());
  });
});
