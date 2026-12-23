import { describe, expect, it } from "vitest";
import { formatClock, formatDate, parseRoute } from "../../src/app/format";

describe("formatClock", () => {
  it("formats m:ss and clamps negatives", () => {
    expect(formatClock(58.4)).toBe("0:58");
    expect(formatClock(125)).toBe("2:05");
    expect(formatClock(-3)).toBe("0:00");
  });
});

describe("formatDate", () => {
  it("is empty for no date and a string otherwise", () => {
    expect(formatDate(Date.UTC(2026, 0, 5, 12))).toMatch(/2026/);
    expect(formatDate(0)).toBe("");
  });
});

describe("parseRoute", () => {
  it("routes by query", () => {
    expect(parseRoute("")).toEqual({ kind: "home" });
    expect(parseRoute("?job=a1")).toEqual({ kind: "player", job: "a1", file: null });
    expect(parseRoute("?file=x")).toEqual({ kind: "player", job: null, file: "x" });
    expect(parseRoute("?export&job=a1")).toEqual({ kind: "export", job: "a1", file: null });
    expect(parseRoute("?t=3")).toEqual({ kind: "home" });
  });
});
