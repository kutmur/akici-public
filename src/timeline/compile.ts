import type { Explainer, Say, Slide } from "../markup/types";
import { parseNarration } from "./narration";
import type { SayAudio, VoiceProvider } from "./voice";

export interface Cue {
  t: number;
  anchor: string;
  lines?: [number, number];
  selector?: string;
}

export interface WordSpan {
  text: string;
  start: number;
  end: number;
}

export interface SayTrack {
  say: Say;
  slideIndex: number;
  start: number;
  end: number;
  words: WordSpan[];
  cues: Cue[];
  audioUrl?: string;
}

export interface SlideTrack {
  index: number;
  slide: Slide;
  start: number;
  end: number;
  says: SayTrack[];

  cues: Cue[];
}

export interface Timeline {
  duration: number;
  slides: SlideTrack[];
  says: SayTrack[];
}

export const SAY_GAP = 0.3;
export const SLIDE_HOLD = 0.6;
export const EMPTY_SLIDE = 2.5;

export function compileTimeline(explainer: Explainer, audio: SayAudio[]): Timeline {
  const slides: SlideTrack[] = [];
  const says: SayTrack[] = [];
  let cursor = 0;
  let audioIndex = 0;

  explainer.slides.forEach((slide, index) => {
    const start = cursor;
    const track: SlideTrack = { index, slide, start, end: start, says: [], cues: [] };
    for (const say of slide.says) {
      const a = audio[audioIndex++];
      if (!a) throw new Error(`Missing audio for say "${say.title}" on slide "${slide.anchor}"`);
      const { words, links } = parseNarration(say.text);
      if (a.words.length !== words.length) {
        throw new Error(`Say "${say.title}": ${words.length} words but ${a.words.length} timings`);
      }
      const sayStart = cursor;
      const spans = words.map((text, i) => ({
        text,
        start: sayStart + a.words[i].start,
        end: sayStart + a.words[i].end,
      }));
      const cues = links.map((l) => {
        const cue: Cue = { t: spans[l.word]?.start ?? sayStart, anchor: l.anchor };
        if (l.lines) cue.lines = l.lines;
        if (l.selector !== undefined) cue.selector = l.selector;
        return cue;
      });
      const sayTrack: SayTrack = {
        say,
        slideIndex: index,
        start: sayStart,
        end: sayStart + a.duration,
        words: spans,
        cues,
        audioUrl: a.audioUrl,
      };
      track.says.push(sayTrack);
      track.cues.push(...cues);
      says.push(sayTrack);
      cursor = sayTrack.end + SAY_GAP;
    }
    track.end = track.says.length ? track.says[track.says.length - 1].end + SLIDE_HOLD : start + EMPTY_SLIDE;
    cursor = track.end;
    slides.push(track);
  });

  return { duration: cursor, slides, says };
}

export async function buildTimeline(explainer: Explainer, voice: VoiceProvider): Promise<Timeline> {
  const all = explainer.slides.flatMap((s) => s.says);
  const audio = await Promise.all(all.map((s) => voice.voice(s)));
  return compileTimeline(explainer, audio);
}

export function slideIndexAt(timeline: Timeline, t: number): number {
  const { slides } = timeline;
  if (!slides.length) return -1;
  for (let i = slides.length - 1; i >= 0; i--) if (t >= slides[i].start) return i;
  return 0;
}

export function activeCue(track: SlideTrack, t: number): Cue | null {
  let found: Cue | null = null;
  for (const c of track.cues) {
    if (c.t <= t) found = c;
    else break;
  }
  return found;
}

export function wordAt(timeline: Timeline, t: number): { say: number; word: number } | null {
  for (let s = 0; s < timeline.says.length; s++) {
    const say = timeline.says[s];
    if (t < say.start || t >= say.end) continue;
    for (let w = say.words.length - 1; w >= 0; w--) if (t >= say.words[w].start) return { say: s, word: w };
  }
  return null;
}
