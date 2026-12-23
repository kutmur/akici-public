import type { WordTiming } from "./voice";

export interface CharEvent {
  charStart: number;
  charEnd: number;
  start: number;
  end?: number;
}

export function alignWords(words: string[], events: CharEvent[], duration: number): WordTiming[] {
  const ranges: Array<[number, number]> = [];
  let pos = 0;
  for (const w of words) {
    ranges.push([pos, pos + w.length]);
    pos += w.length + 1;
  }

  const sorted = events.map((e) => ({ ...e })).sort((a, b) => a.start - b.start || a.charStart - b.charStart);
  sorted.forEach((e, i) => {
    if (e.end === undefined) e.end = i + 1 < sorted.length ? sorted[i + 1].start : duration;
  });

  const out = words.map(() => ({ start: NaN, end: NaN }));
  let first = 0;
  for (const e of sorted) {
    while (first < ranges.length && ranges[first][1] <= e.charStart) first++;
    for (let i = first; i < ranges.length && ranges[i][0] < e.charEnd; i++) {
      if (e.charStart >= ranges[i][1]) continue;
      const o = out[i];
      o.start = Number.isNaN(o.start) ? e.start : Math.min(o.start, e.start);
      o.end = Number.isNaN(o.end) ? e.end! : Math.max(o.end, e.end!);
    }
    first = 0;
  }

  let prevStart = 0;
  let prevEnd = 0;
  return out.map((o) => {
    let start = Number.isNaN(o.start) ? prevEnd : o.start;
    start = Math.max(start, prevStart);
    let end = Number.isNaN(o.end) ? start : o.end;
    end = Math.min(Math.max(end, start), Math.max(duration, start));
    prevStart = start;
    prevEnd = end;
    return { start: round(start), end: round(end) };
  });
}

const round = (x: number) => Math.round(x * 1000) / 1000;
