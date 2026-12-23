import { describe, expect, it } from "vitest";
import { fetchedLabel, isLowQuota } from "../../../src/web/features/admin/quota";

describe("isLowQuota", () => {
  const base = { fetchedAt: "t", dailyLimitTokens: 25_000_000 };
  it("flags a daily remainder below 10 percent", () => {
    expect(isLowQuota({ ...base, dailyRemainingTokens: 2_499_999 })).toBe(true);
    expect(isLowQuota({ ...base, dailyRemainingTokens: 2_500_000 })).toBe(false);
  });
  it("stays quiet when a field is missing or the limit is zero", () => {
    expect(isLowQuota({ fetchedAt: "t", dailyRemainingTokens: 1 })).toBe(false);
    expect(isLowQuota({ ...base })).toBe(false);
    expect(isLowQuota({ fetchedAt: "t", dailyLimitTokens: 0, dailyRemainingTokens: 0 })).toBe(false);
  });
});

describe("fetchedLabel", () => {
  it("formats an ISO time and passes junk through", () => {
    expect(fetchedLabel("2026-12-22T17:10:00.000Z", "en")).not.toBe("2026-12-22T17:10:00.000Z");
    expect(fetchedLabel("nope", "en")).toBe("nope");
  });
});
