import type { PlayerLang } from "../i18n";
import type { Cue, SlideTrack } from "../../timeline/compile";

export type PointerTarget = HTMLElement | { x: number; y: number; w: number; h: number } | null;

export interface SlideView {
  readonly el: HTMLElement;
  update(t: number, cue: Cue | null): void;

  target(cue: Cue): PointerTarget;

  settle?(): Promise<void>;
  destroy?(): void;
}

export interface ViewContext {
  track: SlideTrack;
  lang?: PlayerLang;

  scale(): number;
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function slideHeader(title: string, text: string, anchor: string): HTMLElement {
  const head = el("header", "slide-head");
  const h = el("h2", "slide-title", title);
  h.dataset.anchor = anchor;
  head.append(h);
  if (text) head.append(el("p", "slide-text", text));
  return head;
}

export function ramp(t: number, start: number, dur = 0.35): number {
  const x = Math.min(1, Math.max(0, (t - start) / dur));
  return 1 - Math.pow(1 - x, 3);
}
