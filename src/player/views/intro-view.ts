import type { IntroSlide } from "../../markup/types";
import type { Cue } from "../../timeline/compile";
import { el, ramp, type PointerTarget, type SlideView, type ViewContext } from "./view";

export class IntroView implements SlideView {
  readonly el = el("section", "slide slide-intro");
  private title: HTMLElement;
  private text: HTMLElement;

  constructor(
    private slide: IntroSlide,
    private ctx: ViewContext,
  ) {
    this.title = el("h1", "intro-title", slide.title);
    this.title.dataset.anchor = slide.anchor;
    this.text = el("p", "intro-text", slide.text);
    this.el.append(this.title, this.text);
  }

  update(t: number): void {
    const k = ramp(t, this.ctx.track.start, 0.6);
    this.title.style.opacity = String(k);
    this.title.style.transform = `translateY(${(1 - k) * 18}px)`;
    this.text.style.opacity = String(ramp(t, this.ctx.track.start + 0.25, 0.6));
  }

  target(cue: Cue): PointerTarget {
    return cue.anchor === this.slide.anchor ? this.title : null;
  }
}
