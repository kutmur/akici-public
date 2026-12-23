import { describe, expect, it } from "vitest";
import { canLoadMore, isoToMs, mergePage, pagedUrl } from "../../../src/web/lib/paging";
import { durationLabel, voiceKey } from "../../../src/web/features/gallery/helpers";
import { relativeDate } from "../../../src/web/features/library/format";

describe("paging", () => {
  it("merges pages without duplicates, keeping order", () => {
    const a = [{ id: "1" }, { id: "2" }];
    const b = [{ id: "2" }, { id: "3" }, { id: "3" }];
    expect(mergePage(a, b, (i) => i.id).map((i) => i.id)).toEqual(["1", "2", "3"]);
    expect(a).toHaveLength(2);
  });
  it("builds urls with only the non-empty params", () => {
    expect(pagedUrl("/api/gallery", {})).toBe("/api/gallery");
    expect(pagedUrl("/api/gallery", { q: "  ", cursor: null })).toBe("/api/gallery");
    expect(pagedUrl("/api/gallery", { q: " kara delik ", cursor: "c 1" })).toBe("/api/gallery?q=kara+delik&cursor=c+1");
  });
  it("loads more only with a cursor and when idle", () => {
    expect(canLoadMore("c", false)).toBe(true);
    expect(canLoadMore("c", true)).toBe(false);
    expect(canLoadMore(null, false)).toBe(false);
  });
  it("parses ISO dates and the relative label", () => {
    expect(isoToMs("nope")).toBe(0);
    const now = Date.parse("2026-01-02T00:00:00Z");
    expect(relativeDate(isoToMs("2026-01-01T00:00:00Z"), now, "en", "now")).toBe("yesterday");
  });
  it("labels duration and voice", () => {
    expect(durationLabel(null)).toBe("");
    expect(durationLabel(65)).toBe("1:05");
    expect(voiceKey("ece")).toBe("voice.ece");
  });
});
