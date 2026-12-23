import type { CodeSlide } from "../../markup/types";
import type { Cue } from "../../timeline/compile";
import { tokenizeLine } from "../highlight";
import { playerPlural } from "../i18n";
import { el, slideHeader, type PointerTarget, type SlideView, type ViewContext } from "./view";

const MAX_FONT = 26;
const MIN_FONT = 14;

export class CodeView implements SlideView {
  readonly el = el("section", "slide slide-code");
  private lines: HTMLElement[] = [];
  private body: HTMLElement;
  private wrap = el("div", "code-lines");
  private above = el("div", "code-more is-top");
  private below = el("div", "code-more is-bottom");
  private fitted = false;
  private visible = Infinity;
  private lineH = 0;
  private mark = el("div", "code-mark");
  private shownKey = "";
  private range: [number, number] | null = null;
  private markRect: { x: number; y: number; w: number; h: number } | null = null;

  constructor(
    private slide: CodeSlide,
    private ctx: ViewContext,
  ) {
    this.el.append(slideHeader(slide.title, slide.text, slide.anchor));
    const frame = el("figure", "code-frame");
    if (slide.filename) frame.append(el("figcaption", "code-file", slide.filename));
    this.body = el("div", "code-body");
    this.body.dataset.anchor = slide.anchor;
    slide.code.split(/\r?\n/).forEach((line, i) => {
      const row = el("div", "code-line");
      row.append(el("span", "ln", String(i + 1)));
      const src = el("code", "src");
      for (const tok of tokenizeLine(line, slide.language))
        src.append(tok.kind === "plain" ? document.createTextNode(tok.text) : el("span", `tk-${tok.kind}`, tok.text));
      if (!line) src.append(document.createTextNode(" "));
      row.append(src);
      this.wrap.append(row);
      this.lines.push(row);
    });
    this.above.hidden = true;
    this.below.hidden = true;
    this.body.append(this.wrap, this.mark);
    frame.append(this.body, this.above, this.below);
    this.el.append(frame);
  }

  private fit(): void {
    const body = this.body;
    if (!body.clientHeight) return;
    const overflows = () => body.scrollHeight > body.clientHeight + 1 || body.scrollWidth > body.clientWidth + 1;
    this.wrap.style.transform = "";
    let fs = MAX_FONT;
    body.style.setProperty("--fs", `${fs}px`);
    while (overflows() && fs > MIN_FONT) {
      fs -= 1;
      body.style.setProperty("--fs", `${fs}px`);
    }
    const lineH = this.lines[0]?.offsetHeight || fs * 1.6;
    const room = body.clientHeight - parseFloat(getComputedStyle(body).paddingTop) * 2;
    this.visible = body.scrollWidth > body.clientWidth + 1 ? this.lines.length : Math.max(1, Math.floor(room / lineH));
    this.lineH = lineH;
    if (!this.fitted && document.fonts)
      void document.fonts.ready.then(() => {
        this.fit();
        this.scrollTo(this.range);
      });
    this.fitted = true;
    this.shownKey = "\u0000";
  }

  private scrollTo(range: [number, number] | null): void {
    const n = this.lines.length;
    let offset = 0;
    if (this.visible < n) {
      const first = range ? range[0] - 1 : 0;
      const span = range ? range[1] - range[0] + 1 : 1;
      const lead = Math.max(0, Math.floor((this.visible - span) / 3));
      offset = Math.min(Math.max(0, first - lead), n - this.visible);
    }
    this.wrap.style.transform = offset ? `translateY(${-offset * this.lineH}px)` : "";
    const hiddenAbove = offset;
    const hiddenBelow = Math.max(0, n - offset - this.visible);
    this.above.hidden = hiddenAbove === 0;
    this.below.hidden = hiddenBelow === 0;
    const lang = this.ctx.lang ?? "en";
    this.above.textContent = playerPlural(lang, "codeAbove", hiddenAbove);
    this.below.textContent = playerPlural(lang, "codeBelow", hiddenBelow);
  }

  update(_t: number, cue: Cue | null): void {
    if (!this.fitted) this.fit();
    const own = cue && cue.anchor === this.slide.anchor ? cue : null;
    const key = own ? `${own.lines?.join("-") ?? ""}|${own.selector ?? ""}` : "";
    const range = own ? this.resolveLines(own) : null;
    this.range = range;
    if (key !== this.shownKey) {
      this.shownKey = key;
      if (this.fitted) this.scrollTo(range);
      this.lines.forEach((l) => l.classList.remove("is-active"));
      if (range) for (let i = range[0]; i <= range[1]; i++) this.lines[i - 1]?.classList.add("is-active");
    }

    this.markRect = null;
    this.mark.style.opacity = "0";
    if (own?.selector && range) this.placeMark(range, own.selector);
  }

  private resolveLines(cue: Cue): [number, number] | null {
    if (cue.lines) return cue.lines;
    if (cue.selector) {
      const i = this.slide.code.split(/\r?\n/).findIndex((l) => l.includes(cue.selector!));
      return i >= 0 ? [i + 1, i + 1] : null;
    }
    return null;
  }

  private placeMark([a, b]: [number, number], selector: string): void {
    for (let i = a; i <= b; i++) {
      const src = this.lines[i - 1]?.querySelector("code");
      if (!src) continue;
      const at = (src.textContent ?? "").indexOf(selector);
      if (at < 0) continue;
      const range = document.createRange();
      const start = locate(src, at),
        end = locate(src, at + selector.length);
      if (!start || !end) return;
      range.setStart(start.node, start.offset);
      range.setEnd(end.node, end.offset);
      const r = range.getBoundingClientRect(),
        base = this.body.getBoundingClientRect(),
        s = this.ctx.scale() || 1;
      this.markRect = {
        x: (r.left - base.left) / s - 4,
        y: (r.top - base.top) / s - 2,
        w: r.width / s + 8,
        h: r.height / s + 4,
      };
      Object.assign(this.mark.style, {
        left: `${this.markRect.x}px`,
        top: `${this.markRect.y}px`,
        width: `${this.markRect.w}px`,
        height: `${this.markRect.h}px`,
        opacity: "1",
      });
      return;
    }
  }

  target(cue: Cue): PointerTarget {
    if (cue.anchor !== this.slide.anchor) return null;
    if (cue.selector && this.shownKey.endsWith(`|${cue.selector}`) && this.markRect) return this.mark;
    const range = this.resolveLines(cue);
    return range ? (this.lines[range[0] - 1] ?? this.body) : this.body;
  }
}

function locate(root: Node, offset: number): { node: Text; offset: number } | null {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let left = offset;
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    if (left <= n.length) return { node: n, offset: left };
    left -= n.length;
  }
  return null;
}
