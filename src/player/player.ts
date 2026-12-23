import { applyTheme, resolveTheme } from "../core/themes";
import type { Explainer, Slide } from "../markup/types";
import { activeCue, slideIndexAt, type SlideTrack, type Timeline } from "../timeline/compile";
import { WallClock, type PlayerClock } from "./clock";
import type { SceneSources } from "./scene-runtime";
import { Pointer } from "./pointer";
import { CodeView } from "./views/code-view";
import { IntroView } from "./views/intro-view";
import { LayoutView } from "./views/layout-view";
import { SceneView } from "./views/scene-view";
import type { SlideView, ViewContext } from "./views/view";

export const STAGE_W = 1280;
export const STAGE_H = 720;

export interface PlayerOptions {
  gsapSource: string;
  toolkitSource: string;
  clock?: PlayerClock;
}

type Listener = (t: number) => void;

export class ExplainerPlayer {
  readonly el: HTMLElement;
  private stage: HTMLElement;
  private views: SlideView[];
  private pointer: Pointer;
  private clock: PlayerClock;
  private current = -1;
  private raf = 0;
  private scaleValue = 1;
  private timeListeners = new Set<Listener>();
  private stateListeners = new Set<() => void>();
  private resize: ResizeObserver;

  constructor(
    host: HTMLElement,
    readonly explainer: Explainer,
    readonly timeline: Timeline,
    opts: PlayerOptions,
  ) {
    this.clock = opts.clock ?? new WallClock();
    this.el = document.createElement("div");
    this.el.className = "player-viewport";
    applyTheme(this.el, resolveTheme(explainer.theme));
    this.stage = document.createElement("div");
    this.stage.className = "player-stage";
    this.stage.style.width = `${STAGE_W}px`;
    this.stage.style.height = `${STAGE_H}px`;
    this.el.append(this.stage);
    host.append(this.el);

    const scale = () => this.scaleValue;
    const lang = (explainer.slides.flatMap((s) => s.says)[0]?.lang ?? "en").toLowerCase().startsWith("tr")
      ? "tr"
      : "en";
    this.views = timeline.slides.map((track) =>
      this.makeView(track.slide, { track, scale, lang }, { gsap: opts.gsapSource, toolkit: opts.toolkitSource }),
    );
    for (const v of this.views) {
      v.el.classList.add("is-hidden");
      this.stage.append(v.el);
    }
    this.pointer = new Pointer(this.stage, scale);
    this.stage.append(this.pointer.el);

    this.resize = new ResizeObserver(() => {
      this.scaleValue = this.el.clientWidth / STAGE_W;
      this.stage.style.transform = `scale(${this.scaleValue})`;
      this.render(this.clock.time());
    });
    this.resize.observe(this.el);
    this.render(0);
  }

  private makeView(slide: Slide, ctx: ViewContext, sources: SceneSources): SlideView {
    switch (slide.type) {
      case "intro":
        return new IntroView(slide, ctx);
      case "layout":
        return new LayoutView(slide, ctx);
      case "code":
        return new CodeView(slide, ctx);
      case "scene":
        return new SceneView(slide, ctx, sources);
    }
  }

  get duration(): number {
    return this.timeline.duration;
  }
  get playing(): boolean {
    return this.clock.playing;
  }
  get time(): number {
    return this.clock.time();
  }
  get slideIndex(): number {
    return this.current;
  }

  play(): void {
    if (this.clock.time() >= this.duration - 0.01) this.clock.seek(0);
    this.clock.play();
    this.emitState();
    this.loop();
  }

  pause(): void {
    this.clock.pause();
    cancelAnimationFrame(this.raf);
    this.emitState();
    this.render(this.clock.time());
  }

  toggle(): void {
    if (this.playing) this.pause();
    else this.play();
  }

  seek(t: number): void {
    this.clock.seek(Math.min(this.duration, Math.max(0, t)));
    this.render(this.clock.time());
  }

  async renderFrame(t: number): Promise<void> {
    this.pause();
    this.seek(t);
    await this.views[this.current]?.settle?.();
  }

  onTime(fn: Listener): () => void {
    this.timeListeners.add(fn);
    return () => this.timeListeners.delete(fn);
  }

  onState(fn: () => void): () => void {
    this.stateListeners.add(fn);
    return () => this.stateListeners.delete(fn);
  }

  destroy(): void {
    cancelAnimationFrame(this.raf);
    this.resize.disconnect();
    this.views.forEach((v) => v.destroy?.());
    this.el.remove();
  }

  private loop = (): void => {
    let t = this.clock.time();
    if (t >= this.duration) {
      this.clock.pause();
      this.clock.seek(this.duration);
      t = this.duration;
      this.render(t);
      this.emitState();
      return;
    }
    this.render(t);
    this.raf = requestAnimationFrame(this.loop);
  };

  private render(t: number): void {
    const index = slideIndexAt(this.timeline, t);
    if (index < 0) return;
    if (index !== this.current) {
      this.views[this.current]?.el.classList.add("is-hidden");
      this.views[index].el.classList.remove("is-hidden");
      this.current = index;
    }
    const track: SlideTrack = this.timeline.slides[index];
    const view = this.views[index];
    view.update(t, activeCue(track, t));
    this.pointer.update(t, track, view);
    this.timeListeners.forEach((fn) => fn(t));
  }

  private emitState(): void {
    this.stateListeners.forEach((fn) => fn());
  }
}
