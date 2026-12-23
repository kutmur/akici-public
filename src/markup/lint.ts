import { decodeEntities } from "./entities";
import { parseNarration } from "../timeline/narration";
import { findTheme, THEME_IDS } from "../core/themes";
import { ICON_NAMES } from "../player/toolkit/icon-names.generated";
import { sceneColourIssues } from "./colour-lint";
import type { Explainer, Say, Slide } from "./types";

export interface LintIssue {
  level: "error" | "warning";
  slide: string;
  message: string;
}

export interface LintOptions {
  literalColours?: LintIssue["level"];
}

export const PIPELINE_LINT: Readonly<LintOptions> = { literalColours: "warning" };

const MAX_CODE_LINES = 20;
const MAX_CODE_WIDTH = 80;

export function anchorsOf(slide: Slide): string[] {
  const own = [slide.anchor];
  if (slide.type === "layout") return own.concat(slide.entries.map((e) => e.anchor));
  if (slide.type === "scene") return own.concat(slide.steps.map((s) => s.anchor));
  return own;
}

function sceneParts(source: string): { scripts: string; styles: string; attrs: string } {
  const html = source.replace(/<!--[\s\S]*?-->/g, "");
  const scripts: string[] = [];
  const styles: string[] = [];
  const rest = html
    .replace(/<script\b[^>]*>([\s\S]*?)<\/script>/gi, (_m, code: string) => {
      scripts.push(code);
      return "";
    })
    .replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (_m, css: string) => {
      styles.push(css);
      return "";
    });
  for (const m of rest.matchAll(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) styles.push(m[1] ?? m[2] ?? "");

  const tags = [...html.matchAll(/<[a-z][^>]*>/gi)].map((m) => m[0]).join("\n");
  return { scripts: scripts.join("\n"), styles: styles.join("\n"), attrs: tags };
}

const NAV_GLOBALS = "window|document|top|parent|self|globalThis|frames|this";
const QUOTE = "[\"'\x60]";
const LOCATION_PROPS = "href|assign|replace|reload|pathname|search|hash|host|hostname|origin|protocol";
const QUALIFIED_LOCATION = new RegExp(
  String.raw`\b(?:${NAV_GLOBALS})\s*(?:\.\s*location\b|\[\s*${QUOTE}location${QUOTE}\s*\])`,
);
const BARE_LOCATION = new RegExp(
  String.raw`(?<![\w$.])location\s*(?:=(?!=)|\.\s*(?:${LOCATION_PROPS})\b|\[\s*${QUOTE}(?:${LOCATION_PROPS})${QUOTE}\s*\])`,
);
const QUALIFIED_OPEN = new RegExp(
  String.raw`\b(?:window|self|top|parent|globalThis|frames|this)\s*(?:\.\s*open\b|\[\s*${QUOTE}open${QUOTE}\s*\])`,
);
const BARE_OPEN = /(?<![\w$.])open\s*\(/;
const declaresLocal = (code: string, name: string): boolean =>
  new RegExp(String.raw`\b(?:let|const|var|function|class)\s+${name}\b`).test(code) ||
  new RegExp(String.raw`\(\s*(?:[\w$]+\s*,\s*)*${name}\s*(?:,[^)]*)?\)\s*(?:=>|\{)`).test(code);

function usesLocation(code: string): boolean {
  if (QUALIFIED_LOCATION.test(code)) return true;
  return !declaresLocal(code, "location") && BARE_LOCATION.test(code);
}

function usesOpen(code: string): boolean {
  if (QUALIFIED_OPEN.test(code)) return true;
  return !declaresLocal(code, "open") && BARE_OPEN.test(code);
}

const BLOCKED_TAG = /<(meta|form|iframe|link|object|embed|base|frame|frameset|area|map)(?=[\s/>])/i;
const ANCHOR_TAG = /<a(?=[\s/>])/i;
const CREATED_BLOCKED = /createElement(?:NS)?\s*\([^)]*["'`](?:a|meta|form|iframe|link|object|embed|base)["'`]/i;
const PROTOCOL_RELATIVE_ATTR = /\b(?:src|href|xlink:href|action|formaction|data|poster)\s*=\s*["']?\s*\/\//i;
const PROTOCOL_RELATIVE_URL = /url\(\s*["']?\s*\/\//i;
const JAVASCRIPT_URL = /j[\s\0]*a[\s\0]*v[\s\0]*a[\s\0]*s[\s\0]*c[\s\0]*r[\s\0]*i[\s\0]*p[\s\0]*t[\s\0]*:/i;

function decodeLoose(html: string): string {
  return html
    .replace(/&#x([0-9a-f]{1,6});?/gi, (m, h: string) => safeCode(parseInt(h, 16), m))
    .replace(/&#(\d{1,7});?/g, (m, d: string) => safeCode(parseInt(d, 10), m))
    .replace(/&(?:tab|newline|nbsp);?/gi, " ")
    .replace(/&colon;?/gi, ":");
}

function safeCode(code: number, fallback: string): string {
  return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : fallback;
}
const DATA_HTML_URL = /\b(?:src|href|data)\s*=\s*["']?\s*data:\s*(?:text\/html|image\/svg\+xml)/i;

export function sceneNavigationIssues(source: string): string[] {
  const html = source.replace(/<!--[\s\S]*?-->/g, "");
  const { scripts, styles, attrs } = sceneParts(source);
  const handlers = [...attrs.matchAll(/\bon[a-z]+\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)]
    .map((m) => m[1] ?? m[2] ?? "")
    .join("\n");
  const markup = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
  const out: string[] = [];
  if (usesLocation(scripts) || usesLocation(handlers)) {
    out.push("Scene touches window.location; scenes cannot navigate");
  }
  if (usesOpen(scripts) || usesOpen(handlers)) {
    out.push("Scene calls window.open(); scenes cannot open windows");
  }
  const blocked = BLOCKED_TAG.exec(html);
  if (blocked)
    out.push(`Scene contains a <${blocked[1].toLowerCase()}> element; scenes cannot navigate or embed pages`);
  if (ANCHOR_TAG.test(markup) || CREATED_BLOCKED.test(scripts)) {
    out.push("Scene contains a link (<a>) or creates one; scenes cannot navigate");
  }
  if (PROTOCOL_RELATIVE_ATTR.test(attrs) || PROTOCOL_RELATIVE_URL.test(styles) || PROTOCOL_RELATIVE_URL.test(attrs)) {
    out.push("Scene loads a protocol-relative URL (//host); everything must be inline");
  }
  const decoded = decodeLoose(html);
  if (JAVASCRIPT_URL.test(decoded) || DATA_HTML_URL.test(decodeLoose(attrs))) {
    out.push("Scene uses a javascript: or data: document URL; everything must be inline");
  }
  return out;
}

const ICON_NAME_SET: ReadonlySet<string> = new Set(ICON_NAMES);
const MAX_ICON_NAME = 40;
const INVALID_ICON_NAME = "(invalid name)";

export function sceneIconIssues(source: string): string[] {
  const { scripts } = sceneParts(source);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const m of scripts.matchAll(/\bakici\s*\.\s*icon\s*\(\s*(["'`])([^"'`$]*)\1/g)) {
    if (ICON_NAME_SET.has(m[2])) continue;
    const name = m[2].replace(/[^\w-]/g, "").slice(0, MAX_ICON_NAME);
    const label = name || INVALID_ICON_NAME;
    if (seen.has(label)) continue;
    seen.add(label);
    const stem = name.split("-")[0];
    const near = name
      ? ICON_NAMES.filter((n) => n.includes(stem) || (name.length > 3 && name.includes(n))).slice(0, 8)
      : [];
    out.push(
      `Scene uses unknown icon "${label}" in akici.icon(); ${near.length ? `similar icons: ${near.join(", ")}` : "pick a name from the curated icon list"}`,
    );
  }
  return out;
}

export const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const LINK = /\[[^\]]+\]\(#[\w-]+(?::L\d+(?:-\d+)?)?(?:\s+'[^']*')?\)/g;

function lintSpeech(say: Say, n: number, slide: string, err: (slide: string, message: string) => void) {
  if (/<\s*\/?\s*[a-z][\w:-]*(?=[\s/>])/i.test(say.text))
    err(slide, `Say ${n}: SSML or markup tags such as <break> are not allowed`);
  for (const m of decodeEntities(say.text)
    .replace(LINK, " ")
    .matchAll(/\[[^\]]*\]/g))
    err(slide, `Say ${n}: bracketed stage directions are not spoken by the voice engine; remove ${m[0]}`);
}

export function lintExplainer(ex: Explainer, opts: LintOptions = {}): LintIssue[] {
  const out: LintIssue[] = [];
  const err = (slide: string, message: string) => out.push({ level: "error", slide, message });
  const warn = (slide: string, message: string) => out.push({ level: "warning", slide, message });
  const colour = opts.literalColours === "warning" ? warn : err;

  for (const issue of ex.issues) err("markup", issue.message);
  if (ex.theme && !findTheme(ex.theme))
    warn(
      "markup",
      `Unknown theme "${ex.theme.replace(/[^\w-]/g, "").slice(0, 32)}"; the default theme is used instead. Valid themes: ${THEME_IDS.join(", ")}`,
    );

  const seen = new Map<string, string>();
  for (const slide of ex.slides) {
    for (const a of anchorsOf(slide)) {
      if (!a) continue;

      if (!/^[\w-]+$/.test(a)) err(slide.anchor, `Anchor "${a}" must use only ASCII letters, digits, "-" or "_"`);
      if (seen.has(a)) err(slide.anchor, `Anchor "${a}" is already used on slide "${seen.get(a)}"`);
      else seen.set(a, slide.anchor);
    }
  }

  ex.slides.forEach((slide, i) => {
    const name = slide.anchor || `slide ${i + 1}`;
    if (i === 0 && slide.type !== "intro")
      warn(name, "The first slide should be the intro: a plain item with title and text");
    if (slide.type === "intro" && !slide.text) warn(name, "The intro needs a one-sentence text");
    if (!slide.says.length) err(name, "Slide has no narration");

    const local = new Set(anchorsOf(slide));
    const linked = new Set<string>();
    slide.says.forEach((say, s) => {
      if (!/^\s*\[/.test(say.text)) warn(name, `Say ${s + 1} should open with a link to its slide`);
      lintSpeech(say, s + 1, name, err);
      for (const link of parseNarration(say.text).links) {
        linked.add(link.anchor);
        if (!seen.has(link.anchor)) {
          err(name, `Link to unknown anchor "#${link.anchor}"`);
          continue;
        }
        if (!local.has(link.anchor)) warn(name, `Link "#${link.anchor}" points at another slide`);
        if (slide.type === "code" && link.anchor === slide.anchor) {
          const lines = slide.code.split(/\r?\n/);
          if (link.lines) {
            const [a, b] = link.lines;
            if (a < 1 || b > lines.length || a > b) {
              err(name, `Line ref L${a}-${b} is outside the code (${lines.length} lines)`);
              continue;
            }
            if (
              link.selector &&
              !lines
                .slice(a - 1, b)
                .join("\n")
                .includes(link.selector)
            ) {
              err(name, `Selector '${link.selector}' is not on line ${a === b ? a : `${a}-${b}`}`);
            }
          } else if (link.selector && !slide.code.includes(link.selector)) {
            err(name, `Selector '${link.selector}' does not appear in the code`);
          }
        }
      }
    });

    if (slide.type === "layout") {
      if (!slide.entries.length) err(name, "Layout has no entries");
      for (const e of slide.entries)
        if (!linked.has(e.anchor)) warn(name, `Entry "${e.anchor}" is never linked, so it never animates in`);
    }
    if (slide.type === "code") {
      const lines = slide.code.split(/\r?\n/);
      if (!slide.code.trim()) err(name, "Code item is empty");
      if (lines.length > MAX_CODE_LINES)
        err(name, `Code has ${lines.length} lines; at most ${MAX_CODE_LINES} fit a slide`);
      const wide = lines.findIndex((l) => l.length > MAX_CODE_WIDTH);
      if (wide >= 0) warn(name, `Line ${wide + 1} is wider than ${MAX_CODE_WIDTH} characters`);
    }
    if (slide.type === "scene") {
      if (!/data-composition-id\s*=\s*"([\w-]+)"/.test(slide.source))
        err(name, "Scene has no root with data-composition-id");
      if (!slide.steps.length) warn(name, "Scene has no steps");
      for (const step of slide.steps) {
        if (!new RegExp(`addLabel\\(\\s*["']${escapeRe(step.anchor)}["']`).test(slide.source)) {
          err(name, `Step "${step.anchor}" has no matching tl.addLabel("${step.anchor}")`);
        }
        if (!linked.has(step.anchor)) warn(name, `Step "${step.anchor}" is never linked, so it never plays on cue`);
      }
      const { scripts, styles: css, attrs } = sceneParts(slide.source);

      const styles = `${css}\n${scripts}`;
      if (/setTimeout|setInterval|requestAnimationFrame/.test(scripts)) {
        err(name, "Scene uses timers; all motion must live on the timeline so it can be seeked");
      }
      if (/\bfetch\s*\(/.test(scripts)) err(name, "Scene uses fetch(); scenes cannot use the network");
      if (/^\s*import\s+[\w{*"']/m.test(scripts) || /\bimport\s*\(/.test(scripts))
        err(name, "Scene uses import; everything must be inline");
      if (/\b(?:src|href)\s*=\s*["']?\s*https?:\/\//i.test(attrs) || /url\(\s*["']?\s*https?:\/\//i.test(styles))
        err(name, "Scene loads an external URL in src/href; everything must be inline");
      for (const message of sceneNavigationIssues(slide.source)) err(name, message);
      for (const message of sceneColourIssues(slide.source)) colour(name, message);
      for (const message of sceneIconIssues(slide.source)) err(name, message);
      if (/@keyframes/i.test(styles))
        err(name, "Scene uses @keyframes; all motion must live on the timeline so it can be seeked");
      if (/\btransition\s*:/i.test(styles))
        err(name, "Scene uses a CSS transition; all motion must live on the timeline so it can be seeked");
    }
  });

  if (ex.followups.length !== 2) warn("end", `Expected 2 follow-ups, found ${ex.followups.length}`);
  if (!ex.complete) warn("markup", "Markup is incomplete (stream still open or an item is unclosed)");
  return out;
}
