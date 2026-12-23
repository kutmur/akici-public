// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { LayoutSlide } from "../../src/markup/types";
import type { SlideTrack } from "../../src/timeline/compile";
import { LayoutView } from "../../src/player/views/layout-view";

function build(natural: number, box: number, gapShare = 0) {
  const slide = {
    type: "layout",
    layout: "ul",
    anchor: "l",
    title: "T",
    text: "",
    says: [],
    entries: [
      { anchor: "a", title: "A", text: "x" },
      { anchor: "b", title: "B", text: "y" },
    ],
  } as LayoutSlide;
  const track = { index: 0, slide, start: 0, end: 5, says: [], cues: [] } as unknown as SlideTrack;
  const view = new LayoutView(slide, { track, scale: () => 1 });
  const list = view.el.querySelector(".layout") as HTMLElement;
  const num = (name: string) => Number(list.style.getPropertyValue(name) || 1);
  Object.defineProperty(list, "clientHeight", { value: box, configurable: true });
  Object.defineProperty(list, "clientWidth", { value: 1000, configurable: true });
  Object.defineProperty(list, "scrollWidth", { value: 1000, configurable: true });
  Object.defineProperty(list, "scrollHeight", {
    get: () => natural * num("--k") * (1 - gapShare) + natural * num("--k") * num("--g") * gapShare,
    configurable: true,
  });
  const nodes = [...view.el.querySelectorAll<HTMLElement>(".entry")];
  for (const n of nodes) {
    Object.defineProperty(n, "scrollHeight", { value: 10, configurable: true });
    Object.defineProperty(n, "clientHeight", { value: 10, configurable: true });
  }
  return { view, list, nodes, cueOn: (anchor: string) => ({ t: 0, anchor }) };
}

describe("LayoutView.fit", () => {
  it("keeps k at 1 when everything fits", () => {
    const { view, list } = build(500, 600);
    view.update(0, null);
    expect(list.style.getPropertyValue("--k")).toBe("1");
    expect(list.classList.contains("is-clipped")).toBe(false);
  });

  it("decreases k in 0.05 steps until the content fits", () => {
    const { view, list } = build(800, 600);
    view.update(0, null);
    expect(Number(list.style.getPropertyValue("--k"))).toBe(0.75);
    expect(list.style.getPropertyValue("--g")).toBe("1");
    expect(list.classList.contains("is-clipped")).toBe(false);
  });

  it("stops at the minimum scale then compacts gaps before clipping", () => {
    const { view, list } = build(1000, 480, 0.5);
    view.update(0, null);
    expect(Number(list.style.getPropertyValue("--k"))).toBe(0.5);
    expect(Number(list.style.getPropertyValue("--g"))).toBeLessThan(1);
    expect(Number(list.style.getPropertyValue("--g"))).toBeGreaterThanOrEqual(0.2);
  });

  it("marks the list clipped when nothing more can shrink and keeps the active entry visible", () => {
    const { view, list, nodes, cueOn } = build(3000, 400);
    Object.defineProperty(nodes[1], "offsetTop", { value: 900, configurable: true });
    Object.defineProperty(nodes[1], "offsetHeight", { value: 100, configurable: true });
    view.update(0, cueOn("b"));
    expect(Number(list.style.getPropertyValue("--k"))).toBe(0.5);
    expect(Number(list.style.getPropertyValue("--g"))).toBe(0.2);
    expect(list.classList.contains("is-clipped")).toBe(true);
    expect(list.scrollTop).toBe(600);
  });

  it("restores entry transforms after measuring", () => {
    const { view, nodes } = build(800, 600);
    nodes[0].style.transform = "translateY(7px)";
    (view as unknown as { fit(): void }).fit();
    expect(nodes[0].style.transform).toBe("translateY(7px)");
  });

  it("does nothing while hidden and fits once it becomes visible", () => {
    const { view, list } = build(800, 0);
    view.update(0, null);
    expect(list.style.getPropertyValue("--k")).toBe("");
    Object.defineProperty(list, "clientHeight", { value: 600, configurable: true });
    view.update(0.1, null);
    expect(Number(list.style.getPropertyValue("--k"))).toBe(0.75);
  });
});
