import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Logo, monogram } from "../../../src/web/features/composer/logos";
import { groupItems, type SelectorItem } from "../../../src/web/features/composer/Selector";

describe("Logo", () => {
  it("renders an image for a known logo", () => {
    const html = renderToStaticMarkup(createElement(Logo, { name: "qwen-color" }));
    expect(html).toContain("<img");
    expect(html).toContain('data-logo="qwen-color"');
  });
  it("falls back to a monogram tile for an unknown logo", () => {
    const html = renderToStaticMarkup(createElement(Logo, { name: "openbmb" }));
    expect(html).not.toContain("<img");
    expect(html).toContain('data-logo-fallback="true"');
    expect(html).toContain(">OB<");
  });
  it("renders the Gemma monogram tile", () => {
    const html = renderToStaticMarkup(createElement(Logo, { name: "gemma" }));
    expect(html).not.toContain("<img");
    expect(html).toContain(">GM<");
  });
  it("renders nothing without a name", () => {
    expect(renderToStaticMarkup(createElement(Logo, { name: "" }))).toBe("");
  });
  it("derives monograms", () => {
    expect(monogram("foo-color")).toBe("FO");
  });
});

describe("groupItems", () => {
  it("groups rows by lab keeping order", () => {
    const mk = (id: string, group: string): SelectorItem => ({ id, label: id, logo: "", group, testId: id });
    const g = groupItems([mk("a", "X"), mk("b", "Y"), mk("c", "X")]);
    expect(g.map((x) => [x.name, x.items.map((i) => i.id)])).toEqual([
      ["X", ["a", "c"]],
      ["Y", ["b"]],
    ]);
  });
});
