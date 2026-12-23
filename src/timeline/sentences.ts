export interface Sentence {
  startWord: number;

  endWord: number;
  text: string;

  cut?: boolean;
}

export const MAX_SENTENCE_CHARS = 4096;

export const MIN_SENTENCE_WORDS = 3;

const NEVER_END = new Set([
  "dr.",
  "prof.",
  "doç.",
  "av.",
  "st.",
  "no.",
  "mr.",
  "mrs.",
  "ms.",
  "sn.",
  "bkz.",
  "örn.",
  "öğr.",
  "uzm.",
  "yrd.",
  "t.c.",
  "cad.",
  "mah.",
  "sok.",
  "gen.",
  "alb.",
  "kd.",
  "ör.",
]);

const END_IF_UPPER_NEXT = new Set(["vb.", "vs.", "vd.", "yy.", "a.ş.", "ltd.", "şti.", "inc.", "co."]);

const CLOSERS = /["'”’»)\]}]+$/u;
const TERMINAL = /[.!?…:]$/u;

function bare(word: string): string {
  return word.replace(CLOSERS, "");
}

function startsUpper(word: string | undefined): boolean {
  if (word === undefined) return true;
  const m = /[\p{L}\p{N}]/u.exec(word);
  if (!m) return true;
  return m[0] !== m[0].toLocaleLowerCase("tr") || /\p{N}/u.test(m[0]);
}

function endsSentence(word: string, next: string | undefined): boolean {
  const w = bare(word);
  if (!TERMINAL.test(w)) return false;
  if (!w.endsWith(".")) return true;
  if (w.endsWith("...")) return true;
  const lower = w.toLocaleLowerCase("tr").replace(/^[("'“‘«[{]+/u, "");
  if (NEVER_END.has(lower)) return false;
  if (/^\p{L}\.$/u.test(lower)) return false;
  if (END_IF_UPPER_NEXT.has(lower) || /^(\p{L}\.){2,}$/u.test(lower)) return next === undefined || startsUpper(next);
  if (/^\d+\.$/u.test(lower)) return next === undefined || startsUpper(next);
  return true;
}

function capChunks(words: string[], from: number, to: number, max: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let start = from;
  while (start < to) {
    let len = 0;
    let end = start;
    let lastComma = -1;
    while (end < to) {
      const add = words[end].length + (end > start ? 1 : 0);
      if (len + add > max && end > start) break;
      len += add;
      end++;
      if (/[,;]$/u.test(words[end - 1])) lastComma = end;
    }
    if (end < to && lastComma > start) end = lastComma;
    out.push([start, end]);
    start = end;
  }
  return out;
}

export function splitSentences(words: string[], maxChars: number = MAX_SENTENCE_CHARS): Sentence[] {
  if (words.length === 0) return [];
  const pieces: Array<[number, number]> = [];
  let start = 0;
  for (let i = 0; i < words.length; i++) {
    if (endsSentence(words[i], words[i + 1])) {
      pieces.push([start, i + 1]);
      start = i + 1;
    }
  }
  if (start < words.length) pieces.push([start, words.length]);

  const length = (p: [number, number]) => words.slice(p[0], p[1]).join(" ").length;

  const merged: Array<[number, number]> = [];
  for (let k = 0; k < pieces.length; k++) {
    const p = pieces[k];
    const prev = merged[merged.length - 1];
    if (p[1] - p[0] < MIN_SENTENCE_WORDS) {
      if (prev && length([prev[0], p[1]]) <= maxChars) {
        prev[1] = p[1];
        continue;
      }
      const next = pieces[k + 1];
      if (!prev && next && length([p[0], next[1]]) <= maxChars) {
        pieces[k + 1] = [p[0], next[1]];
        continue;
      }
    }
    merged.push([p[0], p[1]]);
  }
  return merged.flatMap(([a, b]) =>
    capChunks(words, a, b, maxChars).map(([s, e], i, all): Sentence => {
      const piece: Sentence = { startWord: s, endWord: e, text: words.slice(s, e).join(" ") };
      if (i < all.length - 1) piece.cut = true;
      return piece;
    }),
  );
}
