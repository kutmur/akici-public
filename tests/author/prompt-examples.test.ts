import { describe, expect, it, vi } from "vitest";
import { MODE_SPECS } from "../../src/author/modes";
import { createErrorRecoveryPrompt, SCENE_EXAMPLES, SYSTEM_PROMPT } from "../../src/author/prompt";
import { findTheme, THEME_IDS, THEME_TOKEN_NAMES } from "../../src/core/themes";
import { lintExplainer, sceneIconIssues } from "../../src/markup/lint";
import { parseExplainer } from "../../src/markup/parse";
import { ICON_NAMES } from "../../src/player/toolkit/icon-names.generated";

const INTRO = `<item anchor="intro" title="Intro" text="A short intro."></item>
<say lang="en-US" title="Intro" text="[This is the intro](#intro) of the explainer."/>
`;
const FOLLOWUPS = `
<followup prompt="One"/>
<followup prompt="Two"/>`;

function wrap(example: string): string {
  return (example.includes('anchor="intro"') ? "" : INTRO) + example + FOLLOWUPS;
}

describe("prompt few-shot scenes", () => {
  it("has four examples embedded in the system prompt", () => {
    expect(SCENE_EXAMPLES).toHaveLength(4);
    for (const e of SCENE_EXAMPLES) expect(SYSTEM_PROMPT).toContain(e);
  });

  it.each(SCENE_EXAMPLES.map((e, i) => [i, e] as const))("example %i parses and lints clean", (_i, example) => {
    const ex = parseExplainer(wrap(example));
    expect(ex.complete).toBe(true);
    expect(ex.issues).toEqual([]);
    expect(lintExplainer(ex)).toEqual([]);
    expect(ex.slides.some((s) => s.type === "scene")).toBe(true);
  });

  it("shows a valid theme on the real intro line next to the timeline example and shows each toolkit API", () => {
    const m = /<item anchor="intro" theme="([\w-]+)"/.exec(SYSTEM_PROMPT);
    expect(m).not.toBeNull();
    expect(findTheme(m![1]!)).toBeDefined();
    expect(SCENE_EXAMPLES[3]).not.toContain("theme=");
    expect(SCENE_EXAMPLES[3]).not.toContain('anchor="intro"');
    const all = SCENE_EXAMPLES.join("\n");
    for (const api of ["akici.rough.", "akici.draw(", "akici.icon(", "akici.chart.bar("]) expect(all).toContain(api);
  });

  it.each(SCENE_EXAMPLES.map((e, i) => [i, e] as const))(
    "example %i keeps its own text within the composition rule",
    (_i, example) => {
      const cdata = /<!\[CDATA\[([^]*?)\]\]>/.exec(example)![1]!;
      const html = cdata.slice(0, cdata.indexOf("<style>"));
      const css = /<style>([^]*?)<\/style>/.exec(cdata)![1]!;
      const labels = [...html.matchAll(/>([^<>]*[^<>\s][^<>]*)</g)];
      expect(labels.length).toBeLessThanOrEqual(6);
      const sizes = [...css.matchAll(/font-size:\s*(\d+)px/g)].map((x) => Number(x[1]));
      expect(sizes.length).toBeGreaterThan(0);
      for (const px of sizes) expect(px).toBeGreaterThanOrEqual(30);
    },
  );

  it("wraps every scene script in the prompt in an IIFE", () => {
    const scripts = [...SYSTEM_PROMPT.matchAll(/<script>([^]*?)<\/script>/g)].map((m) => m[1]!.trim());
    expect(scripts.length).toBeGreaterThanOrEqual(5);
    for (const script of scripts) {
      expect(script.startsWith("(function () {")).toBe(true);
      expect(script.endsWith("})();")).toBe(true);
    }
  });

  it("only uses allowlisted icons", () => {
    for (const e of SCENE_EXAMPLES) expect(sceneIconIssues(e)).toEqual([]);
  });
});

describe("prompt toolkit documentation", () => {
  it("lists every allowlisted icon exactly", () => {
    const m = /Icon names \(the complete allowlist\): ([^\n]+)\./.exec(SYSTEM_PROMPT);
    expect(m).not.toBeNull();
    expect(m![1]!.split(", ")).toEqual([...ICON_NAMES]);
  });

  it("documents every theme id and the global-scope pitfall", () => {
    for (const id of ["classic", "paper", "pastel", "cream", "contrast-light", "ocean", "midnight", "forest", "vivid"])
      expect(SYSTEM_PROMPT).toContain(id);
    expect(SYSTEM_PROMPT).toMatch(/\$, \$\$, box, link and hidePaths/);
  });
});

describe("prompt consistency with the runtime", () => {
  it("mentions only akici names that exist on the real toolkit entry", async () => {
    const fakeWindow: Record<string, unknown> = {};
    vi.stubGlobal("window", fakeWindow);
    await import("../../src/player/toolkit/entry");
    vi.unstubAllGlobals();
    const toolkit = fakeWindow.akici as Record<string, unknown>;
    expect(toolkit).toBeDefined();
    const mentions = new Set([...SYSTEM_PROMPT.matchAll(/akici((?:\.[a-zA-Z]+)+)/g)].map((m) => m[1]!.slice(1)));
    expect(mentions.size).toBeGreaterThanOrEqual(8);
    for (const path of mentions) {
      let node: unknown = toolkit;
      for (const part of path.split(".")) {
        node = (node as Record<string, unknown>)[part];
        expect(node, `akici.${path}`).toBeDefined();
      }
    }
  });

  it("uses only known tokens in var(--name) mentions", () => {
    const names = new Set([...SYSTEM_PROMPT.matchAll(/var\(--([\w-]+)\)/g)].map((m) => m[1]!));
    expect(names.size).toBeGreaterThan(5);
    for (const n of [...names].filter((x) => x !== "name"))
      expect(THEME_TOKEN_NAMES as readonly string[], n).toContain(n);
  });

  it("suggests only real theme ids in every mode hint", () => {
    for (const spec of Object.values(MODE_SPECS))
      for (const id of spec.themes.split(", ")) expect(THEME_IDS).toContain(id);
  });

  it("feeds a literal-colour lint error back through the repair prompt", () => {
    const xml = `${INTRO}<item type="scene" anchor="s" title="T" text="t">
<item anchor="st1" title="one"/>
<![CDATA[<div data-composition-id="s" data-width="960" data-height="540"><svg><rect fill="#ff0000"/></svg></div>
<script>(function () { const tl = gsap.timeline({ paused: true }); tl.addLabel("st1"); window.__timelines["s"] = tl; })();</script>]]></item>
<say lang="en-US" title="T" text="[Hi](#s) [one](#st1)"/>${FOLLOWUPS}`;
    const errors = lintExplainer(parseExplainer(xml))
      .filter((i) => i.level === "error")
      .map((i) => i.message);
    expect(errors.length).toBeGreaterThan(0);
    const repair = createErrorRecoveryPrompt(errors, xml)[1]!.content;
    for (const message of errors) expect(repair).toContain(message);
    expect(errors.join("\n")).toMatch(/#ff0000/i);
  });
});
