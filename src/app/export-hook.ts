import type { ExplainerPlayer } from "../player/player";
import type { Timeline } from "../timeline/compile";

export interface ExportSay {
  start: number;
  end: number;
  audioUrl?: string;
  words: Array<{ text: string; start: number; end: number }>;
}

export interface ExplainerHook {
  duration: number;
  says: ExportSay[];

  slides: Array<{ start: number; end: number; type: string }>;

  renderFrame(t: number): Promise<void>;
}

declare global {
  interface Window {
    __explainer?: ExplainerHook;
  }
}

export function installExportHook(player: ExplainerPlayer, timeline: Timeline): void {
  window.__explainer = {
    duration: player.duration,
    says: timeline.says.map((s) => ({ start: s.start, end: s.end, audioUrl: s.audioUrl, words: s.words })),
    slides: timeline.slides.map((s) => ({ start: s.start, end: s.end, type: s.slide.type })),
    renderFrame: (t) => player.renderFrame(t),
  };
}
