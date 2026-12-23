import { describe, expect, it } from "vitest";
import { cacheVersionFor } from "../../src/core/model-key";
import { PROMPT_VERSION } from "../../src/core/prompt-hash";

describe("cache version per requested model", () => {
  it("keeps the plain prompt version for no model and for the default Gemini model", () => {
    expect(cacheVersionFor(undefined, "gemini-3.6-flash")).toBe(PROMPT_VERSION);
    expect(cacheVersionFor("gemini-3.6-flash", "gemini-3.6-flash")).toBe(PROMPT_VERSION);
  });
  it("separates every other model", () => {
    expect(cacheVersionFor("glm-5.3", "gemini-3.6-flash")).toBe(`${PROMPT_VERSION}:glm-5.3`);
    expect(cacheVersionFor("glm-5.3", "gemini-3.6-flash")).not.toBe(cacheVersionFor("qwen3.8-flash-next", "x"));
  });
  it("encodes separators so ids containing a colon stay distinct and unambiguous", () => {
    const a = cacheVersionFor("org:model", "g");
    expect(a).toBe(`${PROMPT_VERSION}:org%3Amodel`);
    expect(a.split(":")).toHaveLength(2);
    expect(cacheVersionFor("org", "g")).not.toBe(a);
    expect(decodeURIComponent(a.slice(PROMPT_VERSION.length + 1))).toBe("org:model");
  });
});
