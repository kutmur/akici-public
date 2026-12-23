import { decodeEntities } from "./entities";
import type {
  Attrs,
  CodeSlide,
  Explainer,
  LayoutSlide,
  ParseIssue,
  ParseResult,
  RawItem,
  RawNode,
  SceneSlide,
  Slide,
} from "./types";

const OPEN_TAG = /<(item|say|followup)\b((?:\s+[\w-]+\s*=\s*"[^"]*")*)\s*(\/?)>/y;
const ATTR = /([\w-]+)\s*=\s*"([^"]*)"/g;
const CDATA_OPEN = "<![CDATA[";
const CDATA_CLOSE = "]]>";

function parseAttrs(text: string): Attrs {
  const attrs: Attrs = {};
  for (const m of text.matchAll(ATTR)) attrs[m[1]] = decodeEntities(m[2]);
  return attrs;
}

export function parseMarkup(src: string): ParseResult {
  const nodes: RawNode[] = [];
  const issues: ParseIssue[] = [];
  const stack: RawItem[] = [];
  let complete = true;
  let i = 0;

  while (i < src.length) {
    if (src.startsWith(CDATA_OPEN, i)) {
      const end = src.indexOf(CDATA_CLOSE, i + CDATA_OPEN.length);
      if (end < 0) {
        complete = false;
        break;
      }
      const top = stack[stack.length - 1];
      const content = src.slice(i + CDATA_OPEN.length, end);
      if (top) top.cdata = (top.cdata ?? "") + content;
      else issues.push({ offset: i, message: "CDATA block outside any item" });
      i = end + CDATA_CLOSE.length;
      continue;
    }

    if (src.startsWith("</item>", i)) {
      if (!stack.pop()) issues.push({ offset: i, message: "Closing </item> without an open item" });
      i += 7;
      continue;
    }

    if (src[i] === "<") {
      OPEN_TAG.lastIndex = i;
      const m = OPEN_TAG.exec(src);
      if (!m) {
        const close = src.indexOf(">", i);
        if (close < 0) {
          complete = false;
          break;
        }
        issues.push({ offset: i, message: `Unsupported markup: ${src.slice(i, Math.min(close + 1, i + 40))}` });
        i = close + 1;
        continue;
      }
      const [whole, tag, attrText, selfClosing] = m;
      const attrs = parseAttrs(attrText);
      const top = stack[stack.length - 1];
      if (tag === "item") {
        const item: RawItem = { kind: "item", attrs, children: [], body: "", cdata: null, offset: i };
        if (top) top.children.push(item);
        else nodes.push(item);
        if (!selfClosing) stack.push(item);
      } else {
        if (top) {
          issues.push({
            offset: i,
            message: `<${tag}> inside item "${top.attrs.anchor ?? "?"}"; close the item first`,
          });
        }
        if (!selfClosing) issues.push({ offset: i, message: `<${tag}> must be self-closing` });
        nodes.push(tag === "say" ? { kind: "say", attrs, offset: i } : { kind: "followup", attrs, offset: i });
      }
      i += whole.length;
      continue;
    }

    const next = src.indexOf("<", i);
    const end = next < 0 ? src.length : next;
    const text = src.slice(i, end);
    const top = stack[stack.length - 1];
    if (top) top.body += text;
    else if (text.trim()) issues.push({ offset: i, message: `Text outside any item: "${text.trim().slice(0, 40)}"` });
    i = end;
  }

  if (stack.length) complete = false;
  return { nodes, issues, complete };
}

function trimCode(code: string): string {
  return code.replace(/^\r?\n/, "").replace(/\s+$/, "");
}

function toSlide(item: RawItem, isFirst: boolean, issues: ParseIssue[]): Slide | null {
  const a = item.attrs;
  const base = { anchor: a.anchor ?? "", title: a.title ?? "", text: a.text ?? "", says: [] };
  if (!base.anchor) issues.push({ offset: item.offset, message: `Slide "${base.title}" has no anchor` });

  if (a.type === "code") {
    const slide: CodeSlide = {
      ...base,
      type: "code",
      language: a.language ?? "",
      filename: a.filename ?? "",
      code: trimCode(item.cdata ?? item.body),
    };
    return slide;
  }
  if (a.type === "scene" || a.type === "hyperframe") {
    const slide: SceneSlide = {
      ...base,
      type: "scene",
      steps: item.children.map((c) => ({ anchor: c.attrs.anchor ?? "", title: c.attrs.title ?? "" })),
      source: item.cdata ?? "",
    };
    return slide;
  }
  if (a.layout === "cards" || a.layout === "ul" || a.layout === "ol") {
    const slide: LayoutSlide = {
      ...base,
      type: "layout",
      layout: a.layout,
      entries: item.children.map((c) => ({
        anchor: c.attrs.anchor ?? "",
        title: c.attrs.title ?? "",
        text: c.attrs.text ?? "",
      })),
    };
    return slide;
  }
  if (!a.type && !a.layout && isFirst) return { ...base, type: "intro" };

  const kind = a.type ? `type="${a.type}"` : a.layout ? `layout="${a.layout}"` : "plain item";
  issues.push({ offset: item.offset, message: `Slide "${base.anchor}": ${kind} is not supported by this player yet` });
  return null;
}

export function toExplainer(result: ParseResult): Explainer {
  const issues = [...result.issues];
  const slides: Slide[] = [];
  const followups: string[] = [];
  let firstItem = true;

  for (const node of result.nodes) {
    if (node.kind === "item") {
      const slide = toSlide(node, firstItem, issues);
      firstItem = false;
      if (slide) slides.push(slide);
    } else if (node.kind === "say") {
      const last = slides[slides.length - 1];
      const say = { lang: node.attrs.lang ?? "en-US", title: node.attrs.title ?? "", text: node.attrs.text ?? "" };
      if (last) last.says.push(say);
      else issues.push({ offset: node.offset, message: "<say> before the first slide" });
    } else if (node.attrs.prompt) {
      followups.push(node.attrs.prompt);
    }
  }

  const opening = result.nodes.find((n): n is RawItem => n.kind === "item");
  const theme = opening?.attrs.theme?.trim() || undefined;
  const intro = slides[0]?.type === "intro" ? slides[0] : undefined;
  return {
    title: intro?.title ?? "Untitled explainer",
    description: intro?.text ?? "",
    slides,
    followups,
    ...(theme ? { theme } : {}),
    issues,
    complete: result.complete,
  };
}

export function parseExplainer(src: string): Explainer {
  return toExplainer(parseMarkup(src));
}
