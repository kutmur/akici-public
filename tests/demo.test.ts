import { loadExplainerXml } from "./support/fixtures";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { lintExplainer } from "../src/markup/lint";
import { parseExplainer } from "../src/markup/parse";
import { buildTimeline } from "../src/timeline/compile";
import { SimulatedVoice } from "../src/timeline/voice";
import { explainerNames, resolveExplainer } from "../scripts/explainers";

const demo = loadExplainerXml("how-the-player-works");

describe("demo explainer", () => {
  it("parses into the expected slides", () => {
    const ex = parseExplainer(demo);
    expect(ex.slides.map((s) => `${s.type}:${s.anchor}`)).toEqual([
      "intro:intro",
      "scene:pipe",
      "layout:slide-kinds",
      "scene:cue",
      "code:scene-time-code",
      "scene:exp",
    ]);
  });

  it("passes the markup check with no issues", () => {
    expect(lintExplainer(parseExplainer(demo))).toEqual([]);
  });

  it("compiles to a timeline with every scene step cued in order", async () => {
    const ex = parseExplainer(demo);
    const tl = await buildTimeline(ex, new SimulatedVoice());
    for (const track of tl.slides) {
      if (track.slide.type !== "scene") continue;
      const stepCues = track.cues
        .map((c) => c.anchor)
        .filter((a) => track.slide.type === "scene" && track.slide.steps.some((s) => s.anchor === a));
      expect(stepCues).toEqual(track.slide.steps.map((s) => s.anchor));
    }
    expect(tl.duration).toBeGreaterThan(40);
  });
});

describe("every explainer in explainers/", () => {
  for (const name of explainerNames()) {
    it(`${name} parses, passes the markup check and compiles`, async () => {
      const ex = parseExplainer(readFileSync(resolveExplainer(name).path, "utf8"));
      expect(ex.slides.length).toBeGreaterThan(0);
      expect(lintExplainer(ex)).toEqual([]);
      await expect(buildTimeline(ex, new SimulatedVoice())).resolves.toBeTruthy();
    });
  }
});

describe("resolveExplainer", () => {
  it("takes a name from explainers/ or a path, and says which names exist", () => {
    expect(resolveExplainer("oynatici-tr")).toMatchObject({ name: "oynatici-tr" });
    expect(resolveExplainer("explainers/oynatici-tr.xml").name).toBe("oynatici-tr");
    expect(() => resolveExplainer("nope")).toThrow(/how-the-player-works, oynatici-tr/);
  });
});
