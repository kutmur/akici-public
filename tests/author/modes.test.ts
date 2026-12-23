import { describe, expect, it } from "vitest";
import { MODE_SPECS, modeBlock } from "../../src/author/modes";
import { createAuthorPrompt, createErrorRecoveryPrompt, SYSTEM_PROMPT } from "../../src/author/prompt";
import { NARRATION_MODES } from "../../src/core/narration-mode";
import { cacheVersionFor } from "../../src/core/model-key";
import { PROMPT_VERSION } from "../../src/core/prompt-hash";

describe("narration modes", () => {
  it("has a style spec for each of the eleven modes", () => {
    expect(Object.keys(MODE_SPECS).sort()).toEqual([...NARRATION_MODES].sort());
  });

  it.each(NARRATION_MODES)("%s keeps the format rules untouched and adds its own block after them", (mode) => {
    const system = createAuthorPrompt("konu", "tr", mode)[0]!.content;
    expect(system.startsWith(SYSTEM_PROMPT)).toBe(true);
    expect(system.slice(SYSTEM_PROMPT.length)).toBe(modeBlock(mode));
    expect(system).toContain(`## Narration mode: ${mode}`);
    expect(system).toContain("## STRICT OUTPUT FORMAT");
    expect(system.indexOf("## STRICT OUTPUT FORMAT")).toBeLessThan(system.indexOf("## Narration mode"));
    expect(modeBlock(mode)).not.toMatch(/<item|<followup|CDATA/);
  });

  it("defaults to educational and gives every mode a distinct block", () => {
    expect(createAuthorPrompt("x")[0]!.content).toBe(createAuthorPrompt("x", "tr", "educational")[0]!.content);
    const blocks = new Set(NARRATION_MODES.map((m) => modeBlock(m)));
    expect(blocks.size).toBe(11);
  });

  it("maps concise and executive to basit and deep_dive to derin", () => {
    expect(modeBlock("concise")).toContain("basit tier");
    expect(modeBlock("executive")).toContain("basit tier");
    expect(modeBlock("deep_dive")).toContain("derin tier");
    expect(modeBlock("practical")).toContain("judge the tier from the topic");
  });

  it("applies the mode to the repair prompt too", () => {
    const sys = createErrorRecoveryPrompt(["boom"], "<x/>", [], "socratic")[0]!.content;
    expect(sys).toContain("## Narration mode: socratic");
  });

  it("keys the cache by mode, leaving the default mode on the plain key", () => {
    expect(cacheVersionFor(undefined, "g", "educational")).toBe(PROMPT_VERSION);
    expect(cacheVersionFor(undefined, "g")).toBe(PROMPT_VERSION);
    expect(cacheVersionFor(undefined, "g", "socratic")).toBe(`${PROMPT_VERSION}+socratic`);
    expect(cacheVersionFor("glm-5.3", "g", "debate")).toBe(`${PROMPT_VERSION}:glm-5.3+debate`);
    expect(cacheVersionFor(undefined, "g", "socratic")).not.toBe(cacheVersionFor(undefined, "g", "debate"));
  });
});
