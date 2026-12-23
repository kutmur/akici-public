import type { SceneSlide } from "../markup/types";
import type { Cue, SlideTrack } from "./compile";

export type Labels = Array<[string, number]>;

export function sceneTimeAt(track: SlideTrack, labels: Labels, total: number, t: number): number {
  const slide = track.slide as SceneSlide;
  if (t <= track.start) return 0;

  const index = new Map(labels.map(([name], i) => [name, i]));
  const segment = (anchor: string): [number, number] => {
    if (anchor === slide.anchor) return [0, labels.length ? labels[0][1] : total];
    const i = index.get(anchor)!;
    return [labels[i][1], i + 1 < labels.length ? labels[i + 1][1] : total];
  };

  const cues: Cue[] = [
    { t: track.start, anchor: slide.anchor },
    ...track.cues.filter((c) => c.anchor === slide.anchor || index.has(c.anchor)),
  ].sort((a, b) => a.t - b.t);

  let k = -1;
  for (let i = 0; i < cues.length; i++) if (cues[i].t <= t) k = i;
  const cue = cues[k];
  const [from, to] = segment(cue.anchor);
  const next = cues[k + 1];
  const room = next ? next.t - cue.t : Infinity;
  const rate = Math.max(1, (to - from) / room);
  return Math.min(to, from + (t - cue.t) * rate);
}
