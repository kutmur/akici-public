import { describe, expect, it } from "vitest";
import type { LlmClient } from "../../../src/core/ports";
import { checkXml } from "../../../src/author/stream";
import { ProviderUnavailableError } from "../../../src/core/errors";
import { nullLogger } from "../../../src/server/adapters/log";
import { loadFixtureXml } from "../../../src/server/fakes/fake-llm";
import { ValidateStage } from "../../../src/server/pipeline/stages/validate";

const colourXml = loadFixtureXml().replace(
  '<div class="gunes"></div>',
  '<div class="gunes" style="background:#ff00aa"></div>',
);
const iconXml = loadFixtureXml().replace(
  'window.__timelines["yorunge"]',
  'akici.icon("nope-icon");\nwindow.__timelines["yorunge"]',
);

function repeatingLlm(content: string): LlmClient & { calls: number } {
  const llm = {
    calls: 0,
    async complete() {
      llm.calls++;
      return { content, finishReason: "stop" as const };
    },
  };
  return llm;
}

const ctx = () => ({ jobId: "j", signal: new AbortController().signal, report() {}, log: nullLogger });

describe("ValidateStage literal colours", () => {
  it("keeps literal colours an error in the authoring repair check", () => {
    const checked = checkXml(colourXml);
    expect(checked.valid).toBe(false);
    expect(checked.errors.some((e) => /hardcodes colours/.test(e))).toBe(true);
  });

  it("asks the LLM to repair literal colours but accepts the markup when they remain", async () => {
    const llm = repeatingLlm(colourXml);
    const out = await new ValidateStage(llm).run(colourXml, ctx());
    expect(llm.calls).toBeGreaterThan(0);
    expect(out).toContain("background:#ff00aa");
  });

  it("still rejects an unknown icon after repair", async () => {
    const llm = repeatingLlm(iconXml);
    await expect(new ValidateStage(llm).run(iconXml, ctx())).rejects.toMatchObject({
      problems: expect.arrayContaining([expect.stringMatching(/unknown icon "nope-icon"/)]),
    });
  });

  it("accepts the lowest-scoring round that passes relaxed lint, not the strict best", async () => {
    const raw = colourXml.replace(/<followup [^>]*\/>\n?/, "");
    const repair = loadFixtureXml().replace('tl.addLabel("y-gunes");\n', "");
    expect(repair).not.toBe(loadFixtureXml());
    const strictRaw = checkXml(raw);
    const strictRepair = checkXml(repair);
    expect(strictRaw.errors).toHaveLength(1);
    expect(strictRaw.warnings.length).toBeGreaterThan(0);
    expect(strictRepair.errors).toEqual([expect.stringMatching(/has no matching tl.addLabel/)]);
    expect(strictRepair.warnings).toHaveLength(0);
    const llm = repeatingLlm(repair);
    const out = await new ValidateStage(llm).run(raw, ctx());
    expect(llm.calls).toBeGreaterThan(0);
    expect(out).toContain("background:#ff00aa");
    expect(out).toContain('tl.addLabel("y-gunes")');
  });

  it("accepts markup with only literal colours when no LLM is configured", async () => {
    const out = await new ValidateStage().run(colourXml, ctx());
    expect(out).toContain("background:#ff00aa");
  });

  it("still needs an LLM for markup with other errors", async () => {
    await expect(new ValidateStage().run(iconXml, ctx())).rejects.toBeInstanceOf(ProviderUnavailableError);
  });
});
