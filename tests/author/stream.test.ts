import { describe, it, expect } from "vitest";
import { checkXml, generateExplainerXml, repairXml, validateXml } from "../../src/author/stream.js";
import type { LlmClient, LlmRequest } from "../../src/core/ports";

const good = `
<item anchor="intro" title="Test" text="A short test explainer."></item>
<say lang="en-US" title="Test" text="[This explainer](#intro) is a test."/>
<item layout="ul" anchor="points" title="Points" text="Two points">
<item anchor="p1" title="First"/>
<item anchor="p2" title="Second"/>
</item>
<say lang="en-US" title="Points" text="[Two points](#points): [the first](#p1) and [the second](#p2)."/>
<followup prompt="One?"/>
<followup prompt="Two?"/>
`.trim();

describe("Author Stream", () => {
  describe("validateXml", () => {
    it("accepts markup the player can load", () => {
      const result = validateXml(good);
      expect(result.error).toBeUndefined();
      expect(result.valid).toBe(true);
      expect(result.warnings).toEqual([]);
    });

    it("rejects the old <explainer><slides> format", () => {
      const result = validateXml(
        `<explainer><metadata><title>T</title></metadata><slides><slide type="intro"><title>I</title></slide></slides></explainer>`,
      );
      expect(result.valid).toBe(false);
    });

    it("rejects links to unknown anchors", () => {
      const result = validateXml(good.replace("#p2", "#missing"));
      expect(result.valid).toBe(false);
      expect(result.error).toContain("unknown anchor");
    });

    it("reports cross-slide links as warnings", () => {
      const result = validateXml(good.replace("is a test.", "links [elsewhere](#points)."));
      expect(result.valid).toBe(true);
      expect(result.warnings.join("\n")).toContain("points at another slide");
    });
  });
});

describe("token limits", () => {
  it("leaves maxTokens to the client for generation and repair", async () => {
    const reqs: LlmRequest[] = [];
    const llm: LlmClient = {
      async complete(req) {
        reqs.push(req);
        return { content: good, finishReason: "stop", usage: { promptTokens: 1, completionTokens: 1 } } as never;
      },
    };
    await generateExplainerXml(llm, "p");
    await repairXml(llm, checkXml("<item/>"), 1);
    expect(reqs.length).toBeGreaterThanOrEqual(2);
    for (const r of reqs) expect(r.maxTokens).toBeUndefined();
  });
});

describe("repairXml", () => {
  const reply = (content: string) =>
    ({ content, finishReason: "stop", usage: { promptTokens: 1, completionTokens: 1 } }) as never;

  const noSay = good.replace(/<say lang="en-US" title="Points"[^\n]*\n/, "");
  const withWarning = good.replace("[the second](#p2)", "the second");

  it("stops after a round that returns valid markup with only warnings", async () => {
    let calls = 0;
    const llm: LlmClient = {
      async complete() {
        calls++;
        return reply(withWarning);
      },
    };
    const first = checkXml("<item/>");
    expect(first.valid).toBe(false);
    const result = await repairXml(llm, first, 3);
    expect(calls).toBe(1);
    expect(result.valid).toBe(true);
    expect(result.warnings.length).toBeGreaterThan(0);
  });

  it("does not call the model for markup that is valid with warnings", async () => {
    let calls = 0;
    const llm: LlmClient = {
      async complete() {
        calls++;
        return reply(good);
      },
    };
    const first = checkXml(withWarning);
    expect(first.valid).toBe(true);
    expect(first.warnings.length).toBeGreaterThan(0);
    const result = await repairXml(llm, first, 2);
    expect(calls).toBe(0);
    expect(result).toBe(first);
  });

  it("stops early when a round returns the same errors as the one before", async () => {
    const bad = noSay;
    let calls = 0;
    const llm: LlmClient = {
      async complete() {
        calls++;
        return reply(bad);
      },
    };
    const first = checkXml(bad);
    expect(first.valid).toBe(false);
    const result = await repairXml(llm, first, 5);
    expect(calls).toBe(1);
    expect(result.valid).toBe(false);
  });

  it("keeps going while the errors change", async () => {
    const a = noSay;
    const b = noSay.replace("<followup", "<item/>\n<followup");
    const replies = [b, good];
    let calls = 0;
    const llm: LlmClient = {
      async complete() {
        return reply(replies[calls++]!);
      },
    };
    const result = await repairXml(llm, checkXml(a), 3);
    expect(calls).toBe(2);
    expect(result.valid).toBe(true);
  });

  it("sanitizes quotes in a repair reply before checking it", async () => {
    const quoted = good.replace("[This explainer](#intro) is a test.", '[This explainer](#intro) says "hi" here.');
    const llm: LlmClient = {
      async complete() {
        return reply(quoted);
      },
    };
    const result = await repairXml(llm, checkXml("<item/>"), 1);
    expect(result.valid).toBe(true);
    expect(result.xml).toContain("&quot;hi&quot;");
  });

  it("scores errors before warnings and reports them separately", () => {
    const checked = checkXml(noSay);
    expect(checked.errors).toHaveLength(1);
    expect(checked.errors[0]).toContain("no narration");
    expect(checkXml(withWarning).errors).toEqual([]);
  });
});
