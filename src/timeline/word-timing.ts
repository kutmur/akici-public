import type { CharEvent } from "./align";

export const PAUSE_MATCH_MAX_DISTANCE_S = 0.6;

export const PUNCTUATION_WEIGHT = 0.5;

const PAUSE_WORD = /[,;—–)]["”’')]*$/u;
const TRAILING_PUNCT = /[.,;:!?…—–)]["”’')]*$/u;

export function wordWeight(word: string): number {
  const letters = (word.match(/[\p{L}\p{N}]/gu) ?? []).length;
  return Math.max(letters, 1) + (TRAILING_PUNCT.test(word) ? PUNCTUATION_WEIGHT : 0);
}

interface Span {
  start: number;
  end: number;
}

function matchPauses(predicted: number[], pauses: Span[]): number[] {
  const n = predicted.length;
  const m = pauses.length;
  const mids = pauses.map((p) => (p.start + p.end) / 2);

  const best: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = 1; i <= n; i++) {
    best[i][0] = i * PAUSE_MATCH_MAX_DISTANCE_S;
    for (let j = 1; j <= m; j++) {
      const skipCand = best[i - 1][j] + PAUSE_MATCH_MAX_DISTANCE_S;
      const skipPause = best[i][j - 1];
      const match = best[i - 1][j - 1] + Math.abs(predicted[i - 1] - mids[j - 1]);
      best[i][j] = Math.min(skipCand, skipPause, match);
    }
  }
  const out = new Array<number>(n).fill(-1);
  let i = n;
  let j = m;
  const eps = 1e-12;
  while (i > 0 && j > 0) {
    const match = best[i - 1][j - 1] + Math.abs(predicted[i - 1] - mids[j - 1]);
    if (Math.abs(best[i][j] - match) < eps) {
      out[i - 1] = j - 1;
      i--;
      j--;
    } else if (Math.abs(best[i][j] - best[i][j - 1]) < eps) {
      j--;
    } else {
      i--;
    }
  }
  return out;
}

export function estimateSentenceEvents(
  words: string[],
  sentence: { startWord: number; endWord: number },
  window: { start: number; end: number },
  pauses: Array<{ start: number; end: number }>,
): CharEvent[] {
  const { startWord, endWord } = sentence;
  const count = endWord - startWord;
  if (count <= 0) return [];
  const ws = words.slice(startWord, endWord);
  const weights = ws.map(wordWeight);
  const total = weights.reduce((a, b) => a + b, 0);
  const winEnd = Math.max(window.end, window.start);

  const interior = pauses
    .filter((p) => p.start > window.start && p.end < winEnd && p.end > p.start)
    .sort((a, b) => a.start - b.start);
  const candidates: number[] = [];
  const predicted: number[] = [];
  let cum = 0;
  ws.forEach((w, i) => {
    cum += weights[i];
    if (i < count - 1 && PAUSE_WORD.test(w)) {
      candidates.push(i);
      predicted.push(window.start + ((winEnd - window.start) * cum) / total);
    }
  });
  const matched = interior.length && candidates.length ? matchPauses(predicted, interior) : [];

  const segments: Array<{ from: number; to: number; start: number; end: number }> = [];
  let from = 0;
  let segStart = window.start;
  candidates.forEach((c, k) => {
    const p = matched[k] !== undefined && matched[k] >= 0 ? interior[matched[k]] : undefined;
    if (!p) return;
    segments.push({ from, to: c + 1, start: segStart, end: p.start });
    from = c + 1;
    segStart = p.end;
  });
  segments.push({ from, to: count, start: segStart, end: winEnd });

  let offset = 0;
  for (let i = 0; i < startWord; i++) offset += words[i].length + 1;

  const events: CharEvent[] = [];
  let pos = offset;
  for (const seg of segments) {
    let segWeight = 0;
    for (let i = seg.from; i < seg.to; i++) segWeight += weights[i];
    const duration = Math.max(seg.end - seg.start, 0);
    let before = 0;
    for (let i = seg.from; i < seg.to; i++) {
      const start = seg.start + (duration * before) / segWeight;
      before += weights[i];
      const end = seg.start + (duration * before) / segWeight;
      events.push({ charStart: pos, charEnd: pos + ws[i].length, start, end });
      pos += ws[i].length + 1;
    }
  }
  return events;
}
