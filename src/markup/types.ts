export type Attrs = Record<string, string>;

export interface RawItem {
  kind: "item";
  attrs: Attrs;
  children: RawItem[];
  body: string;
  cdata: string | null;
  offset: number;
}
export interface RawSay {
  kind: "say";
  attrs: Attrs;
  offset: number;
}
export interface RawFollowup {
  kind: "followup";
  attrs: Attrs;
  offset: number;
}
export type RawNode = RawItem | RawSay | RawFollowup;

export interface ParseIssue {
  offset: number;
  message: string;
}

export interface ParseResult {
  nodes: RawNode[];
  issues: ParseIssue[];

  complete: boolean;
}

export interface Say {
  lang: string;
  title: string;
  text: string;
}

interface SlideBase {
  anchor: string;
  title: string;
  text: string;
  says: Say[];
}

export interface IntroSlide extends SlideBase {
  type: "intro";
}

export interface LayoutEntry {
  anchor: string;
  title: string;
  text: string;
}

export interface LayoutSlide extends SlideBase {
  type: "layout";
  layout: "cards" | "ul" | "ol";
  entries: LayoutEntry[];
}

export interface CodeSlide extends SlideBase {
  type: "code";
  language: string;
  filename: string;
  code: string;
}

export interface SceneStep {
  anchor: string;
  title: string;
}

export interface SceneSlide extends SlideBase {
  type: "scene";
  steps: SceneStep[];

  source: string;
}

export type Slide = IntroSlide | LayoutSlide | CodeSlide | SceneSlide;

export interface Explainer {
  title: string;
  description: string;
  slides: Slide[];
  followups: string[];
  theme?: string;
  issues: ParseIssue[];
  complete: boolean;
}
