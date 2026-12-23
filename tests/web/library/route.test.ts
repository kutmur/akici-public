import { describe, expect, it } from "vitest";
import { parseRoute } from "../../../src/app/format";
import { usableItems } from "../../../src/web/features/library";

describe("slug routes", () => {
  it("parses ?a=<slug> with poster and autoplay", () => {
    expect(parseRoute("?a=abc")).toEqual({ kind: "slug", slug: "abc" });
    expect(parseRoute("?a=abc&poster=1")).toEqual({ kind: "slug", slug: "abc", poster: true });
    expect(parseRoute("?a=abc&autoplay=1")).toEqual({ kind: "slug", slug: "abc", autoplay: true });
    expect(parseRoute("?a=../x")).toEqual({ kind: "home" });
  });
});

describe("library items", () => {
  it("skips items without a slug", () => {
    const out = usableItems([{ slug: "a", title: "t" }, { id: "old", title: "x" }, null, "s"]);
    expect(out.map((i) => i.slug)).toEqual(["a"]);
    expect(usableItems(undefined)).toEqual([]);
  });
});
