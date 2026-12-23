export interface TimedWord {
  text: string;
  start: number;
  end: number;
}

export interface Caption {
  start: number;
  end: number;
  text: string;
}

const MAX_WORDS = 12;
const SOFT_WORDS = 7;


export function buildCaptions(lines: TimedWord[][]): Caption[] {
  const out: Caption[] = [];
  for (const words of lines) {
    let chunk: TimedWord[] = [];
    const flush = () => {
      if (!chunk.length) return;
      out.push({ start: chunk[0].start, end: chunk[chunk.length - 1].end, text: chunk.map(w => w.text).join(" ") });
      chunk = [];
    };
    for (const w of words) {
      chunk.push(w);
      if (/[.?!:;]["')\]]*$/.test(w.text) || chunk.length >= MAX_WORDS || (chunk.length >= SOFT_WORDS && /,$/.test(w.text))) flush();
    }
    flush();
  }
  
  for (let i = 0; i < out.length; i++) {
    const next = out[i + 1]?.start ?? Infinity;
    out[i].end = Math.min(Math.max(out[i].end, out[i].start + 0.8), next);
  }
  return out;
}


export function windowCaptions(captions: Caption[], from: number, to: number): Caption[] {
  return captions
    .filter(c => c.end > from && c.start < to)
    .map(c => ({ ...c, start: Math.max(c.start, from) - from, end: Math.min(c.end, to) - from }));
}

const stamp = (t: number) => {
  const ms = Math.round(Math.max(0, t) * 1000);
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor(ms / 60_000) % 60;
  const s = Math.floor(ms / 1000) % 60;
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${pad(h)}:${pad(m)}:${pad(s)}.${pad(ms % 1000, 3)}`;
};

export function toVtt(captions: Caption[]): string {
  return ["WEBVTT", "", ...captions.map(c => `${stamp(c.start)} --> ${stamp(c.end)}\n${c.text}\n`)].join("\n");
}
