import { decodeEntities } from "../../markup/entities";
import { parseExplainer } from "../../markup/parse";
import { parseNarration } from "../../timeline/narration";

export interface ExplainerText {
  visible: string[];
  hidden: string[];
}

const MIN_LITERAL = 12;

function sceneText(source: string): { visible: string[]; hidden: string[] } {
  const hidden: string[] = [];
  const stripped = source
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<script\b[^>]*>([\s\S]*?)<\/script>/gi, (_m, code: string) => {
      for (const lit of code.matchAll(/(["'`])((?:\\.|(?!\1)[^\\\n])*)\1/g)) {
        const value = lit[2];
        if (value.length >= MIN_LITERAL && /\s/.test(value)) hidden.push(value);
      }
      return " ";
    })
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ");
  const visible: string[] = [];
  for (const m of stripped.matchAll(/(?:^|>)([^<>]+)(?=<|$)/g)) {
    const text = decodeEntities(m[1]).replace(/\s+/g, " ").trim();
    if (text) visible.push(text);
  }
  for (const m of stripped.matchAll(/\b(?:aria-label|title|alt)\s*=\s*"([^"]*)"/gi)) {
    const text = decodeEntities(m[1]).trim();
    if (text) visible.push(text);
  }
  return { visible, hidden };
}

export function collectExplainerText(xml: string, title?: string): ExplainerText {
  const explainer = parseExplainer(xml);
  const visible: string[] = [];
  const hidden: string[] = [];
  const add = (s: string | undefined): void => {
    const t = s?.trim();
    if (t) visible.push(t);
  };
  add(title);
  add(explainer.title);
  add(explainer.description);
  for (const slide of explainer.slides) {
    add(slide.title);
    add(slide.text);
    for (const say of slide.says) add(parseNarration(say.text).words.join(" "));
    if (slide.type === "layout") {
      for (const e of slide.entries) {
        add(e.title);
        add(e.text);
      }
    } else if (slide.type === "code") {
      add(slide.filename);
      add(slide.code);
    } else if (slide.type === "scene") {
      for (const step of slide.steps) add(step.title);
      const scene = sceneText(slide.source);
      for (const v of scene.visible) add(v);
      hidden.push(...scene.hidden);
    }
  }
  for (const f of explainer.followups) add(f);
  return { visible, hidden };
}

export function moderationText(content: ExplainerText): string {
  return [...content.visible, ...content.hidden].join("\n");
}
