import { describe, expect, it } from "vitest";
import { formatDuration, hashHue, posterTone, relativeDate } from "../../../src/web/features/library/format";

describe("library format", () => {
  it("formats durations", () => {
    expect(formatDuration(64)).toBe("1:04");
    expect(formatDuration(0)).toBe("0:00");
    expect(formatDuration(59.6)).toBe("1:00");
  });
  it("relative dates", () => {
    const now = 1_000_000_000_000;
    expect(relativeDate(now - 5000, now, "en", "just now")).toBe("just now");
    expect(relativeDate(now - 3 * 3600_000, now, "en", "x")).toBe("3 hours ago");
    expect(relativeDate(now - 86400_000, now, "en", "x")).toBe("yesterday");
    expect(relativeDate(now - 3 * 86400_000, now, "tr", "x")).toContain("3 g");
  });
  it("hash is stable and tones avoid purple/blue", () => {
    expect(hashHue("abc")).toBe(hashHue("abc"));
    for (const id of ["a", "b", "c", "dd", "eee", "f1", "g22"]) {
      const h = posterTone(id).hue;
      expect(h < 200 || h > 330).toBe(true);
      expect(h <= 190 || h >= 330 || h < 60).toBe(true);
    }
  });
});
