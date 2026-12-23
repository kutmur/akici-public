import type { LayoutSlide } from "../../markup/types";
import type { Cue } from "../../timeline/compile";
import { el, ramp, slideHeader, type PointerTarget, type SlideView, type ViewContext } from "./view";

const MIN_SCALE = 0.5;
const MIN_GAP = 0.2;

export class LayoutView implements SlideView {
  readonly el = el("section", "slide slide-layout");
  private entries = new Map<string, HTMLElement>();
  private revealAt = new Map<string, number>();
  private list: HTMLElement;
  private fitted = false;
  private clipped = false;

  constructor(
    private slide: LayoutSlide,
    ctx: ViewContext,
  ) {
    this.el.append(slideHeader(slide.title, slide.text, slide.anchor));
    const list = el(slide.layout === "cards" ? "div" : slide.layout, `layout layout-${slide.layout}`);
    this.list = list;
    if (slide.layout === "cards") {
      const cols = Math.min(slide.entries.length, slide.entries.length === 4 ? 2 : 3);
      list.style.setProperty("--cols", String(cols));
      list.style.setProperty("--rows", String(Math.max(1, Math.ceil(slide.entries.length / cols))));
    }
    for (const entry of slide.entries) {
      const item = el(slide.layout === "cards" ? "div" : "li", "entry");
      item.dataset.anchor = entry.anchor;
      item.append(el("strong", "entry-title", entry.title));
      if (entry.text) item.append(el("span", "entry-text", entry.text));
      list.append(item);
      this.entries.set(entry.anchor, item);
      const first = ctx.track.cues.find((c) => c.anchor === entry.anchor);
      if (first) this.revealAt.set(entry.anchor, first.t);
    }
    this.el.append(list);
  }

  private fit(): void {
    const list = this.list;
    if (!list.clientHeight) return;
    const nodes = [...this.entries.values()];
    const saved = nodes.map((n) => n.style.transform);
    for (const n of nodes) n.style.transform = "";
    const overflows = () =>
      list.scrollHeight > list.clientHeight + 1 ||
      list.scrollWidth > list.clientWidth + 1 ||
      nodes.some((n) => n.scrollHeight > n.clientHeight + 1);
    let k = 1;
    let g = 1;
    list.style.setProperty("--k", "1");
    list.style.setProperty("--g", "1");
    while (overflows() && k > MIN_SCALE) {
      k = Math.round((k - 0.05) * 100) / 100;
      list.style.setProperty("--k", String(k));
    }
    while (overflows() && g > MIN_GAP) {
      g = Math.round((g - 0.1) * 100) / 100;
      list.style.setProperty("--g", String(g));
    }
    this.clipped = overflows();
    list.classList.toggle("is-clipped", this.clipped);
    if (!this.clipped) list.scrollTop = 0;
    nodes.forEach((n, i) => (n.style.transform = saved[i]));
    this.fitted = true;
  }

  private reveal(node: HTMLElement): void {
    const list = this.list;
    const top = node.offsetTop - list.offsetTop;
    const bottom = top + node.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
  }

  update(t: number, cue: Cue | null): void {
    if (!this.fitted) {
      this.fit();
      if (this.fitted && document.fonts) void document.fonts.ready.then(() => this.fit());
    }
    for (const [anchor, node] of this.entries) {
      const at = this.revealAt.get(anchor);
      const k = at === undefined ? 1 : ramp(t, at);
      node.style.opacity = String(k);
      node.style.transform = `translateY(${(1 - k) * 14}px)`;
      const active = cue?.anchor === anchor;
      node.classList.toggle("is-active", active);
      if (active && this.clipped) this.reveal(node);
    }
  }

  target(cue: Cue): PointerTarget {
    return (
      this.entries.get(cue.anchor) ??
      (cue.anchor === this.slide.anchor ? this.el.querySelector<HTMLElement>(".slide-title") : null)
    );
  }
}
