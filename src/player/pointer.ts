import { activeCue, type Cue, type SlideTrack } from "../timeline/compile";
import type { PointerTarget, SlideView } from "./views/view";

const TRAVEL = 0.35;

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export class Pointer {
  readonly el = document.createElement("div");

  constructor(
    private stage: HTMLElement,
    private scale: () => number,
  ) {
    this.el.className = "pointer";
    this.el.setAttribute("aria-hidden", "true");
  }

  update(t: number, track: SlideTrack, view: SlideView): void {
    const cue = activeCue(track, t);
    const to = cue && this.rect(view.target(cue));
    if (!cue || !to) {
      this.el.style.opacity = "0";
      return;
    }

    const prev = previousCue(track, cue);
    const from = prev ? this.rect(view.target(prev)) : null;
    const k = from ? ease(Math.min(1, (t - cue.t) / TRAVEL)) : 1;
    const ax = from ? anchorPoint(from) : anchorPoint(to);
    const bx = anchorPoint(to);
    const x = ax.x + (bx.x - ax.x) * k,
      y = ax.y + (bx.y - ax.y) * k;
    this.el.style.opacity = "1";
    this.el.style.transform = `translate(${x}px, ${y}px)`;
  }

  private rect(target: PointerTarget): Rect | null {
    if (!target) return null;
    if (!(target instanceof HTMLElement)) return target;
    const r = target.getBoundingClientRect(),
      base = this.stage.getBoundingClientRect(),
      s = this.scale() || 1;
    if (!r.width && !r.height) return null;
    return { x: (r.left - base.left) / s, y: (r.top - base.top) / s, w: r.width / s, h: r.height / s };
  }
}

function anchorPoint(r: Rect): { x: number; y: number } {
  return { x: r.x + Math.min(28, r.w / 2), y: r.y + r.h };
}

function previousCue(track: SlideTrack, cue: Cue): Cue | null {
  const i = track.cues.indexOf(cue);
  return i > 0 ? track.cues[i - 1] : null;
}

function ease(x: number): number {
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}
