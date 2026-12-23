import { anchorsOf, escapeRe } from "../markup/lint";
import { parseMarkup, toExplainer } from "../markup/parse";
import type { RawItem, Slide } from "../markup/types";
import { slugify } from "./saver";

const SAY_TEXT = /(<say\b[^>]*?\stext=")([^"]*)(")/g;
const LINK = /\[([^\]]+)\]\(#([\w-]+)(?::L(\d+)(?:-(\d+))?)?(?:\s+'([^']*)')?\)/g;

const ANCHOR_ATTR = String.raw`(?<![\w-])anchor="`;

const TARGET = /(\]\(\s*#)([^\s:)']+)/g;

const STRAY = new RegExp(`${LINK.source}|\\[([^\\]]*)\\](\\([^)]*\\))?`, "g");

const decode = (s: string) =>
  s
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

const STRICT_TAG = /<(?:item|say|followup)\b(?:\s+[\w-]+\s*=\s*"[^"]*")*\s*\/?>/y;
const TAG_START = /<(?:item|say|followup)\b/g;
const ATTR_START = /\s*([\w-]+)\s*=\s*"/y;
const TAG_END = /\s*\/?>/y;
const VALUE_END = /"(?=\s+[\w-]+\s*=\s*"|\s*\/?>[ \t]*(?:\r?\n|<|$))/g;
const NEXT_TAG = /<(?:item|say|followup)\b|<\/item>/g;
const SELECTOR_OPEN = /\]\(#[\w-]+(?::L\d+(?:-\d+)?)?\s+'/g;
const VALID_SELECTOR = /\]\(#[\w-]+(?::L\d+(?:-\d+)?)?\s+'[^']*'\)/y;
const APOS = /'|&apos;|&#39;|&#x27;/gi;
const CDATA_OPEN = "<![CDATA[";
const CDATA_CLOSE = "]]>";
const MAX_SELECTOR = 200;

function mapOutsideCdata(xml: string, fn: (text: string, offset: number, afterCdata: boolean) => string): string {
  let out = "";
  let i = 0;
  let after = false;
  while (i < xml.length) {
    const open = xml.indexOf(CDATA_OPEN, i);
    if (open < 0) return out + fn(xml.slice(i), i, after);
    const close = xml.indexOf(CDATA_CLOSE, open + CDATA_OPEN.length);
    const end = close < 0 ? xml.length : close + CDATA_CLOSE.length;
    out += fn(xml.slice(i, open), i, after) + xml.slice(open, end);
    i = end;
    after = true;
  }
  return out;
}

export function sanitizeMarkup(xml: string): string {
  return mapOutsideCdata(xml, (text, _offset, afterCdata) => {
    if (afterCdata) text = text.replace(/^\s*<\/(?!item\b)[\w-]+>(?=\s*<\/item>)/, "");
    return fixSelectors(fixTags(text));
  });
}

function fixTags(xml: string): string {
  let out = "";
  let last = 0;
  TAG_START.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TAG_START.exec(xml))) {
    const start = m.index;
    STRICT_TAG.lastIndex = start;
    if (STRICT_TAG.test(xml)) continue;
    const fixed = rewriteTag(xml, start + m[0].length);
    if (!fixed) continue;
    out += xml.slice(last, start + m[0].length) + fixed.text;
    last = fixed.end;
    TAG_START.lastIndex = fixed.end;
  }
  return out + xml.slice(last);
}

function rewriteTag(xml: string, from: number): { text: string; end: number } | null {
  let i = from;
  let text = "";
  for (;;) {
    TAG_END.lastIndex = i;
    const close = TAG_END.exec(xml);
    if (close) return { text: text + close[0], end: i + close[0].length };
    ATTR_START.lastIndex = i;
    const a = ATTR_START.exec(xml);
    if (!a) return null;
    const valueStart = i + a[0].length;
    NEXT_TAG.lastIndex = valueStart;
    const boundary = NEXT_TAG.exec(xml);
    const limit = boundary ? boundary.index : xml.length;
    const window = xml.slice(valueStart, limit);
    VALUE_END.lastIndex = 0;
    const end = VALUE_END.exec(window);
    if (!end) return null;
    const value = window.slice(0, end.index).replace(/"/g, "&quot;");
    text += `${a[0]}${value}"`;
    i = valueStart + end.index + 1;
  }
}

function fixSelectors(xml: string): string {
  return xml.replace(SAY_TEXT, (_w, open: string, text: string, close: string) => open + fixSelectorText(text) + close);
}

function fixSelectorText(text: string): string {
  let out = "";
  let last = 0;
  SELECTOR_OPEN.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = SELECTOR_OPEN.exec(text))) {
    VALID_SELECTOR.lastIndex = m.index;
    if (VALID_SELECTOR.test(text)) continue;
    const from = m.index + m[0].length;
    const nextLink = text.indexOf("[", from);
    const limit = Math.min(nextLink < 0 ? text.length : nextLink, from + MAX_SELECTOR);
    let close = -1;
    for (let c = text.indexOf("')", from); c >= 0 && c < limit; c = text.indexOf("')", c + 1)) {
      if (text[c + 2] !== "'") {
        close = c;
        break;
      }
    }
    if (close < 0) continue;
    const inner = text.slice(from, close);
    const best = inner
      .split(APOS)
      .map((p) => p.trim())
      .reduce((a, b) => (b.length > a.length ? b : a), "");
    const head = m[0].replace(/\s+'$/, "");
    out += text.slice(last, m.index) + head + (best ? ` '${best}'` : "") + ")";
    last = close + 2;
    SELECTOR_OPEN.lastIndex = last;
  }
  return out + text.slice(last);
}

export function normalizeMarkup(xml: string): string {
  xml = asciiAnchors(sanitizeMarkup(xml));
  const result = parseMarkup(xml);
  const tops = result.nodes
    .filter((n): n is RawItem => n.kind === "item")
    .map((item) => ({
      offset: item.offset,
      slide: toExplainer({ nodes: [item], issues: [], complete: true }).slides[0],
    }));
  if (!tops.length) return xml;

  xml = mapOutsideCdata(xml, (text, base) =>
    text.replace(SAY_TEXT, (whole, open: string, body: string, close: string, offset: number) => {
      let slide: Slide | undefined;
      for (const t of tops) {
        if (t.offset >= base + offset) break;
        slide = t.slide;
      }
      return slide ? open + fixSay(body, slide) + close : whole;
    }),
  );

  return keepTwoFollowups(xml);
}

function fixSay(text: string, slide: Slide): string {
  const local = new Set(anchorsOf(slide));
  const code = slide.type === "code" ? slide.code.split(/\r?\n/) : null;

  text = text.replace(TARGET, (whole, open: string, target: string) => {
    if (local.has(target)) return whole;
    const slug = slugify(target);
    return slug && local.has(slug) ? open + slug : whole;
  });

  text = text.replace(LINK, (whole, label: string, anchor: string, l1?: string, l2?: string, sel?: string) => {
    if (!local.has(anchor)) return label;
    if (!code || anchor !== slide.anchor || (!l1 && sel === undefined)) return whole;
    return `[${label}](${codeRef(anchor, code, l1 ? [Number(l1), Number(l2 ?? l1)] : undefined, sel)})`;
  });

  const before = text;
  text = text
    .replace(/&#(?:91|x5b);/gi, "[")
    .replace(/&#(?:93|x5d);/gi, "]")
    .replace(STRAY, (whole: string, ...groups: (string | undefined)[]) => {
      const inner = groups[5];
      if (inner === undefined) return whole;
      const words = inner.trim();

      const anchor = groups[6] ? /^\(\s*#([\w-]+)(?=[\s:)'])/.exec(groups[6])?.[1] : undefined;
      return words && anchor && local.has(anchor) ? `[${words}](#${anchor})` : words;
    });
  if (text !== before) text = tidy(text);

  if (!/^\s*\[/.test(text) && slide.anchor) {
    text = text.replace(/^(\s*)(\S+)/, (_m, ws: string, word: string) => `${ws}[${word}](#${slide.anchor})`);
  }
  return text;
}

function tidy(text: string): string {
  return text
    .replace(/[ \t]{2,}/g, " ")
    .replace(/([.!?])(?:\s+[.,!?;:]+)+(?=\s|$)/g, "$1")
    .replace(/ +([.,!?;:])/g, "$1")
    .replace(/^\s*[.,!?;:]+\s*/, "")
    .trim();
}

function codeRef(anchor: string, code: string[], lines: [number, number] | undefined, sel: string | undefined): string {
  if (sel === undefined) {
    if (!lines) return `#${anchor}`;
    const [a, b] = lines;
    return a >= 1 && b <= code.length && a <= b ? `#${anchor}:L${a}${b > a ? `-${b}` : ""}` : `#${anchor}`;
  }
  const needle = decode(sel);
  if (lines) {
    const [a, b] = lines;
    if (
      a >= 1 &&
      b <= code.length &&
      a <= b &&
      code
        .slice(a - 1, b)
        .join("\n")
        .includes(needle)
    ) {
      return `#${anchor}:L${a}${b > a ? `-${b}` : ""} '${sel}'`;
    }
  }

  const want = lines ? lines[0] : 1;
  let best = -1;
  code.forEach((line, i) => {
    if (line.includes(needle) && (best < 0 || Math.abs(i + 1 - want) < Math.abs(best + 1 - want))) best = i;
  });
  return best >= 0 ? `#${anchor}:L${best + 1} '${sel}'` : `#${anchor}`;
}

function asciiAnchors(xml: string): string {
  const all = [...xml.matchAll(new RegExp(`${ANCHOR_ATTR}([^"]*)"`, "g"))].map((m) => m[1] ?? "");
  const taken = new Set(all.filter((a) => /^[\w-]+$/.test(a)));
  const renames = new Map<string, string>();
  for (const a of all) {
    if (!a || taken.has(a) || renames.has(a)) continue;
    const base = slugify(a) || "anchor";
    let slug = base;
    for (let i = 2; taken.has(slug); i++) slug = `${base}-${i}`;
    taken.add(slug);
    renames.set(a, slug);
  }
  for (const [from, to] of renames) {
    const f = escapeRe(from);
    xml = xml
      .replace(new RegExp(`(${ANCHOR_ATTR})${f}(")`, "g"), `$1${to}$2`)
      .replace(new RegExp(`(\\(\\s*#)${f}(?=[:)\\s'])`, "g"), `$1${to}`)
      .replace(new RegExp(`((?:addLabel\\(|__timelines\\[|data-composition-id=)\\s*["'])${f}(["'])`, "g"), `$1${to}$2`);
  }
  return xml;
}

function keepTwoFollowups(xml: string): string {
  let seen = 0;
  return mapOutsideCdata(xml, (text) =>
    text.replace(/[ \t]*<followup\b[^>]*\/>[ \t]*\r?\n?/g, (m) => (++seen <= 2 ? m : "")),
  );
}
