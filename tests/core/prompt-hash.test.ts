import { describe, expect, it } from "vitest";
import { normalizePrompt, promptHash, PROMPT_VERSION } from "../../src/core/prompt-hash";

describe("prompt hash", () => {
  it("is versioned v6", () => {
    expect(PROMPT_VERSION).toBe("v6");
  });

  it("folds Turkish dotted and dotless I", () => {
    expect(promptHash("İSTANBUL nedir?")).toBe(promptHash("istanbul nedir"));
    expect(promptHash("Işık NEDİR")).toBe(promptHash("ışık nedir"));
    expect(normalizePrompt("Işık NEDİR")).toBe("ışık nedir");
    expect(normalizePrompt("IŞIK")).toBe("ışık");
  });

  it("collapses whitespace and strips trailing punctuation", () => {
    expect(promptHash("  kara   delik.  ")).toBe(promptHash("kara delik"));
    expect(normalizePrompt("kara\n\tdelik?!...")).toBe("kara delik");
    expect(normalizePrompt("neden? evet …")).toBe("neden? evet");
  });

  it("treats NFC and NFD input alike", () => {
    expect(promptHash("güneş")).toBe(promptHash("güneş"));
  });

  it("keeps different words apart and returns hex", () => {
    expect(promptHash("kara delik")).not.toBe(promptHash("beyaz delik"));
    expect(promptHash("a")).toMatch(/^[0-9a-f]{64}$/);
  });
});
