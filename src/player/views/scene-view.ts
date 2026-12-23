import type { SceneSlide } from "../../markup/types";
import type { Cue } from "../../timeline/compile";
import { sceneTimeAt, type Labels } from "../../timeline/scene-time";
import {
  buildSceneLoad,
  parseSceneEvent,
  readThemeCss,
  SCENE_FRAME_PATH,
  type SceneLoadMessage,
  type SceneSources,
} from "../scene-runtime";
import { el, slideHeader, type PointerTarget, type SlideView, type ViewContext } from "./view";

export const SCENE_SETTLE_TIMEOUT_MS = 10_000;

export class SceneView implements SlideView {
  readonly el = el("section", "slide slide-scene");
  private frame = el("iframe", "scene-frame");
  private error = el("p", "scene-error");
  private labels: Labels | null = null;
  private total = 0;
  private seq = 0;
  private acked = 0;
  private lastSent = -1;
  private lastT = 0;
  private waiters: Array<{ seq: number; done: () => void }> = [];
  private ready: Promise<void>;
  private load: SceneLoadMessage;
  private onMessage = (e: MessageEvent) => this.receive(e);

  constructor(
    slide: SceneSlide,
    private ctx: ViewContext,
    sources: SceneSources,
    private settleTimeoutMs: number = SCENE_SETTLE_TIMEOUT_MS,
  ) {
    this.el.append(slideHeader(slide.title, slide.text, slide.anchor));
    const wrap = el("div", "scene-wrap");
    wrap.dataset.anchor = slide.anchor;
    this.frame.setAttribute("sandbox", "allow-scripts");
    this.frame.title = slide.title;
    this.error.hidden = true;
    wrap.append(this.frame, this.error);
    this.el.append(wrap);

    let resolveReady!: () => void;
    this.ready = new Promise((r) => (resolveReady = r));
    this.waiters.push({ seq: 0, done: resolveReady });
    this.load = buildSceneLoad(slide.source, readThemeCss(), sources);
    window.addEventListener("message", this.onMessage);
    this.frame.src = SCENE_FRAME_PATH;
  }

  private showError(message: string): void {
    this.error.textContent = `Scene error: ${message}`;
    this.error.hidden = false;
    this.resolve(Infinity);
  }

  private receive(e: MessageEvent): void {
    if (e.source === null || e.source !== this.frame.contentWindow) return;
    const m = parseSceneEvent(e.data);
    if (!m) return;
    if (m.type === "hello") {
      this.frame.contentWindow?.postMessage(this.load, "*");
    } else if (m.type === "ready") {
      this.labels = m.labels;
      this.total = m.duration;
      this.resolve(0);
      this.update(this.lastT);
    } else if (m.type === "ack") {
      this.acked = Math.max(this.acked, m.seq);
      this.resolve(this.acked);
    } else {
      this.showError(m.message);
    }
  }

  private resolve(upTo: number): void {
    this.waiters = this.waiters.filter((w) => (w.seq <= upTo ? (w.done(), false) : true));
  }

  private send(time: number): void {
    this.lastSent = time;
    this.frame.contentWindow?.postMessage({ __scene: true, cmd: "seek", time, seq: ++this.seq }, "*");
  }

  update(t: number): void {
    this.lastT = t;
    if (!this.labels) return;
    const time = sceneTimeAt(this.ctx.track, this.labels, this.total, t);
    if (Math.abs(time - this.lastSent) > 1e-4) this.send(time);
  }

  async settle(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<void>((done) => {
      timer = setTimeout(() => {
        this.showError(`the scene did not respond within ${this.settleTimeoutMs / 1000}s`);
        done();
      }, this.settleTimeoutMs);
    });
    const settled = (async () => {
      await this.ready;
      const seq = ++this.seq;
      await new Promise<void>((done) => {
        this.waiters.push({ seq, done });
        this.frame.contentWindow?.postMessage({ __scene: true, cmd: "settle", seq }, "*");
      });
    })();
    try {
      await Promise.race([settled, timedOut]);
    } finally {
      clearTimeout(timer);
    }
  }

  target(_cue: Cue): PointerTarget {
    return null;
  }

  destroy(): void {
    window.removeEventListener("message", this.onMessage);
  }
}
