import { describe, expect, it } from "vitest";
import { istanbulDay, nextIstanbulMidnight } from "../../src/core/day";

describe("istanbulDay", () => {
  it("rolls over at 21:00Z", () => {
    expect(istanbulDay(new Date("2026-03-10T20:59:59Z"))).toBe("2026-03-10");
    expect(istanbulDay(new Date("2026-03-10T21:00:00Z"))).toBe("2026-03-11");
  });
  it("handles year end", () => {
    expect(istanbulDay(new Date("2026-12-31T21:00:00Z"))).toBe("2027-01-01");
  });
});

describe("nextIstanbulMidnight", () => {
  it("returns 21:00Z of the same UTC day before the boundary", () => {
    expect(nextIstanbulMidnight(new Date("2026-03-10T20:59:59Z")).toISOString()).toBe("2026-03-10T21:00:00.000Z");
  });
  it("is strictly after the boundary instant", () => {
    expect(nextIstanbulMidnight(new Date("2026-03-10T21:00:00Z")).toISOString()).toBe("2026-03-11T21:00:00.000Z");
  });
  it("works early in the UTC day", () => {
    expect(nextIstanbulMidnight(new Date("2026-03-10T00:30:00Z")).toISOString()).toBe("2026-03-10T21:00:00.000Z");
  });
});
