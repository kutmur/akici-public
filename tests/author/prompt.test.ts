import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createAuthorPrompt, createErrorRecoveryPrompt, SYSTEM_PROMPT } from "../../src/author/prompt";

const original = readFileSync(new URL("./fixtures/original-system-prompt.txt", import.meta.url), "utf8");

describe("system prompt", () => {
  it("keeps the original prompt as a verbatim prefix (prompt cache)", () => {
    expect(original.length).toBeGreaterThan(3000);
    expect(SYSTEM_PROMPT.startsWith(original)).toBe(true);
    expect(createAuthorPrompt("x")[0]!.content.startsWith(original)).toBe(true);
    expect(createErrorRecoveryPrompt("p", "<x/>")[0]!.content.startsWith(original)).toBe(true);
  });

  it("keeps the strict output format section byte-identical", () => {
    const a = SYSTEM_PROMPT.indexOf("## STRICT OUTPUT FORMAT");
    const b = SYSTEM_PROMPT.indexOf("## Document Structure");
    const digest = createHash("sha256").update(SYSTEM_PROMPT.slice(a, b)).digest("hex");
    expect(digest).toBe("f3ea4ba2879f1aee74a0a252a2e8486a71ba5dfe2007a27dde18c0518da14f05");
  });

  it("adds the visual craft and speech sections without audio tags", () => {
    expect(SYSTEM_PROMPT).toContain("## Visual craft");
    expect(SYSTEM_PROMPT).toContain("## Visual toolkit");
    expect(SYSTEM_PROMPT).toContain("## Narration for speech");
    expect(SYSTEM_PROMPT).not.toMatch(/audio tags|\[pause\]/);
    expect(SYSTEM_PROMPT).toMatch(/stage directions/);
    expect(SYSTEM_PROMPT).toMatch(/never write <break>/i);
  });

  it("is constant", () => {
    expect(createAuthorPrompt("a")[0]!.content).toBe(createAuthorPrompt("b", "tr")[0]!.content);
  });

  it("matches the snapshot", () => {
    expect(SYSTEM_PROMPT.slice(original.length)).toMatchSnapshot();
  });
});

describe("createAuthorPrompt", () => {
  it("detects Turkish and lets an explicit language override detection", () => {
    expect(createAuthorPrompt("Türkçe anlat")[1]!.content).toContain('lang="tr-TR"');
    expect(createAuthorPrompt("how do tides work")[1]!.content).toContain('lang="en-US"');
    expect(createAuthorPrompt("Türkçe anlat", "en")[1]!.content).toContain('lang="en-US"');
    expect(createAuthorPrompt("how do tides work", "tr")[1]!.content).toContain('lang="tr-TR"');
  });

  it("escapes think tags in the topic", () => {
    const user = createAuthorPrompt("a <think>b</think> c </THINK>")[1]!.content;
    expect(user).not.toMatch(/<\/?think>/i);
    expect(user).toContain("&lt;think>b&lt;/think>");
  });

  it("puts the topic last", () => {
    const msgs = createAuthorPrompt("tides");
    expect(msgs[msgs.length - 1]!.content.endsWith("Topic: tides")).toBe(true);
  });
});

describe("createErrorRecoveryPrompt offending lines", () => {
  it("quotes the lines a problem points at", () => {
    const xml = '<item anchor="kod" title="K" text=""></item>\n<say lang="tr-TR" text="[Bu] kod."/>';
    const msg = createErrorRecoveryPrompt(
      "[kod] Say 1: bracketed stage directions are not spoken by the voice engine; remove [Bu]",
      xml,
    )[1]!.content;
    expect(msg).toContain('Offending lines (line number: text):\n2: <say lang="tr-TR" text="[Bu] kod."/>');
  });
});

describe("strict format and repair prompt", () => {
  it("states the strict output format near the top with the quote rule", () => {
    const at = SYSTEM_PROMPT.indexOf("## STRICT OUTPUT FORMAT");
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeLessThan(SYSTEM_PROMPT.indexOf("## Document Structure"));
    expect(SYSTEM_PROMPT).toContain("&quot;");
    expect(SYSTEM_PROMPT).toMatch(/contains neither " nor '/);
  });

  it("uses only quote-free selectors in the examples", () => {
    for (const m of SYSTEM_PROMPT.matchAll(/\(#[\w-]+:L\d+(?:-\d+)? '([^']*)'\)/g)) {
      expect(m[1]).not.toMatch(/["']/);
    }
  });

  it("explains an unreadable tag with its line number and cause", () => {
    const xml = ['<item anchor="a" title="A" text=""></item>', '<say lang="tr-TR" text="x "y" z"/>'].join("\n");
    const msg = createErrorRecoveryPrompt(['Unsupported markup: <say lang="tr-TR" text="x "y'], xml)[1]!.content;
    expect(msg).toContain("line 2:");
    expect(msg).toContain("double quote inside an attribute value closes it early; use &quot;");
    expect(msg).toContain("Errors (must fix");
  });

  it("lists warnings separately as optional", () => {
    const msg = createErrorRecoveryPrompt(["boom"], "<x/>", ["[a] Entry never linked"])[1]!.content;
    expect(msg).toContain("Warnings (optional");
    expect(msg.indexOf("Errors (must fix")).toBeLessThan(msg.indexOf("Warnings (optional"));
    expect(createErrorRecoveryPrompt(["boom"], "<x/>")[1]!.content).not.toContain("Warnings (optional");
  });

  it("ignores generic needles when picking offending lines", () => {
    const xml = Array.from({ length: 20 }, (_, i) => `<say lang="tr-TR" text="s${i}"/>`).join("\n");
    const msg = createErrorRecoveryPrompt(['Unsupported markup: <say lang="tr-TR" text="s7'], xml)[1]!.content;
    const block = msg.split("Offending lines (line number: text):\n")[1]?.split("\n\n")[0] ?? "";
    expect(block.split("\n").length).toBeLessThanOrEqual(3);
    expect(block).toContain("8:");
  });

  it("repeats the quote rule in the closing instructions", () => {
    const msg = createErrorRecoveryPrompt(["boom"], "<x/>")[1]!.content;
    expect(msg).toMatch(/Never put a raw double quote inside an attribute value/);
  });

  it("tells scene authors to use setAttribute for SVG geometry", () => {
    expect(SYSTEM_PROMPT).toContain("el.setAttribute('x2', v)");
    expect(SYSTEM_PROMPT).toContain("never assign el.x2 = v");
  });

  it("states the visual quota, stage use, label and fill-text rules", () => {
    expect(SYSTEM_PROMPT).toContain("at least one akici.chart scene");
    expect(SYSTEM_PROMPT).toContain("Use 4-6 scene slides");
    expect(SYSTEM_PROMPT).toContain("at least half of all slides visual scenes");
    expect(SYSTEM_PROMPT).toContain("icons as markers");
    expect(SYSTEM_PROMPT).toContain("fills most of the 960x540 area");
    expect(SYSTEM_PROMPT).toContain("Icons are at least 64px");
    expect(SYSTEM_PROMPT).toContain("at least 12px from any stroke");
    expect(SYSTEM_PROMPT).toContain("never ink or a different on-*");
  });

  it("uses icons of at least 64px in the examples", () => {
    const sizes = [...SYSTEM_PROMPT.matchAll(/akici\.icon\([^)]*size:\s*(\d+)/g)].map((m) => Number(m[1]));
    for (const size of sizes) expect(size).toBeGreaterThanOrEqual(64);
  });
});
