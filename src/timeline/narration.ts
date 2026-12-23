import { decodeEntities } from "../markup/entities";

export interface NarrationLink {
  anchor: string;

  lines?: [number, number];

  selector?: string;

  word: number;

  length: number;
  label: string;
}

export interface Narration {
  words: string[];
  links: NarrationLink[];
}

const TOKEN = new RegExp(
  `\\[([^\\]]+)\\]\\(#([\\w-]+)(?::L(\\d+)(?:-(\\d+))?)?(?:\\s+'([^']*)')?\\)([^\\s[]*)|([^\\s[]+)|(\\[)`,
  "g",
);

export function parseNarration(text: string): Narration {
  const words: string[] = [];
  const links: NarrationLink[] = [];
  for (const m of decodeEntities(text).matchAll(TOKEN)) {
    const [, label, anchor, l1, l2, selector, trailing, plain, bracket] = m;
    if (label !== undefined) {
      const parts = label.trim().split(/\s+/);
      const link: NarrationLink = { anchor, word: words.length, length: parts.length, label };
      if (l1) link.lines = [Number(l1), Number(l2 ?? l1)];
      if (selector !== undefined) link.selector = selector;
      links.push(link);
      parts[parts.length - 1] += trailing ?? "";
      words.push(...parts);
    } else if (plain !== undefined) {
      words.push(plain);
    } else if (bracket !== undefined) {
      words.push(bracket);
    }
  }
  return { words, links };
}
