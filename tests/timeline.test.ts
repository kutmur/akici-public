import { describe, expect, it } from "vitest";
import { parseExplainer } from "../src/markup/parse";
import { activeCue, compileTimeline, SAY_GAP, slideIndexAt, SLIDE_HOLD, wordAt } from "../src/timeline/compile";
import { parseNarration } from "../src/timeline/narration";
import { sceneTimeAt, type Labels } from "../src/timeline/scene-time";
import type { SayAudio } from "../src/timeline/voice";

describe("parseNarration", () => {
  it("strips links to spoken words and records cue positions", () => {
    const n = parseNarration("[The parser](#parse) splits [each chunk](#chunk), fast.");
    expect(n.words).toEqual(["The", "parser", "splits", "each", "chunk,", "fast."]);
    expect(n.links.map((l) => [l.anchor, l.word, l.length])).toEqual([
      ["parse", 0, 2],
      ["chunk", 3, 2],
    ]);
  });

  it("reads line ranges and selectors containing parentheses and encoded quotes", () => {
    const n = parseNarration("[it](#code:L4-8 'fetch(id)') and [this](#html:L1 'class=&quot;grid&quot;')");
    expect(n.links[0]).toMatchObject({ anchor: "code", lines: [4, 8], selector: "fetch(id)" });
    expect(n.links[1]).toMatchObject({ anchor: "html", lines: [1, 1], selector: 'class="grid"' });
  });

  it("treats former audio tags as ordinary bracket text, keeping links intact", () => {
    const n = parseNarration("[excited] Merhaba [the parser](#parse) bitti.");
    expect(n.words).toEqual(["[", "excited]", "Merhaba", "the", "parser", "bitti."]);
    expect(n.links.map((l) => [l.anchor, l.word, l.length])).toEqual([["parse", 3, 2]]);
  });

  it("keeps bracket text as plain words", () => {
    expect(parseNarration("see [note] here").words).toEqual(["see", "[", "note]", "here"]);
  });
});

const evenAudio = (text: string): SayAudio => {
  const n = parseNarration(text).words.length;
  return { words: Array.from({ length: n }, (_, i) => ({ start: i, end: i + 1 })), duration: n };
};

const EX = parseExplainer(`
<item anchor="intro" title="T" text="x"></item>
<say lang="en-US" title="a" text="[One](#intro) two three"/>
<item type="scene" anchor="sc" title="Scene"><item anchor="s1" title="1"/><item anchor="s2" title="2"/><![CDATA[x]]></item>
<say lang="en-US" title="b" text="[Scene](#sc) w w [first](#s1) w w w w [second](#s2) w w"/>
`);
const audio = EX.slides.flatMap((s) => s.says).map((s) => evenAudio(s.text));
const TL = compileTimeline(EX, audio);

describe("compileTimeline", () => {
  it("lays slides end to end and times cues at their first word", () => {
    const [intro, scene] = TL.slides;
    expect(intro.start).toBe(0);
    expect(intro.end).toBe(3 + SLIDE_HOLD);
    expect(scene.start).toBe(intro.end);
    expect(scene.cues.map((c) => [c.anchor, +(c.t - scene.start).toFixed(6)])).toEqual([
      ["sc", 0],
      ["s1", 3],
      ["s2", 8],
    ]);
    expect(TL.duration).toBeCloseTo(scene.start + 11 + SLIDE_HOLD);
  });

  it("finds the slide, cue and word at a time", () => {
    const scene = TL.slides[1];
    expect(slideIndexAt(TL, 0)).toBe(0);
    expect(slideIndexAt(TL, scene.start + 0.01)).toBe(1);
    expect(activeCue(scene, scene.start + 4)?.anchor).toBe("s1");
    expect(wordAt(TL, scene.start + 3.5)).toEqual({ say: 1, word: 3 });
  });

  it("rejects audio whose word count does not match the narration", () => {
    expect(() => compileTimeline(EX, [audio[0], { words: [], duration: 1 }])).toThrow(/11 words but 0 timings/);
  });

  it("uses the say gap only between says", () => {
    expect(SAY_GAP).toBeGreaterThan(0);
  });
});

describe("sceneTimeAt", () => {
  const scene = TL.slides[1];

  const labels: Labels = [
    ["s1", 1],
    ["s2", 2.5],
  ];
  const at = (dt: number) => sceneTimeAt(scene, labels, 4, scene.start + dt);

  it("plays the intro segment, then holds at the first label", () => {
    expect(at(0.5)).toBeCloseTo(0.5);
    expect(at(2)).toBeCloseTo(1);
  });

  it("plays a step from its cue at the scene's speed, then holds", () => {
    expect(at(3.5)).toBeCloseTo(1.5);
    expect(at(7)).toBeCloseTo(2.5);
  });

  it("plays the last step to the end of the timeline", () => {
    expect(at(8.5)).toBeCloseTo(3);
    expect(at(20)).toBeCloseTo(4);
  });

  it("speeds a step up when the next cue comes before it can finish", () => {
    const tight = compileTimeline(EX, [
      audio[0],
      { ...audio[1], words: audio[1].words.map((w, i) => (i >= 8 ? { start: w.start - 4.5, end: w.end - 4.5 } : w)) },
    ]);
    const s = tight.slides[1];

    expect(sceneTimeAt(s, labels, 4, s.start + 3.25)).toBeCloseTo(1.75);
  });
});
