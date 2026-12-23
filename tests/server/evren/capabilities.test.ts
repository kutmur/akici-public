import { describe, expect, it } from "vitest";
import { buildParams, parseModelCard } from "../../../src/server/adapters/evren/capabilities";
import { escapeThinkTags } from "../../../src/server/adapters/evren/sanitize";

describe("parseModelCard", () => {
  it("reads supported_parameters arrays and context_length", () => {
    const c = parseModelCard({ context_length: 1000, supported_parameters: ["Seed", "thinking"] })!;
    expect(c.contextLength).toBe(1000);
    expect([...c.supported].sort()).toEqual(["seed", "thinking"]);
  });
  it("reads nested capability booleans", () => {
    const c = parseModelCard({ capabilities: { thinking: true, seed: false, context_length: 64 } })!;
    expect(c.supported.has("thinking")).toBe(true);
    expect(c.supported.has("seed")).toBe(false);
    expect(c.contextLength).toBe(64);
  });
  it("returns undefined for non-objects", () => {
    expect(parseModelCard("nope")).toBeUndefined();
  });
});

describe("buildParams", () => {
  it("sends nothing without a card", () => {
    expect(buildParams(undefined, { thinking: false, seed: 1 })).toEqual({});
  });
  it("sends only advertised parameters", () => {
    const card = parseModelCard({ supported_parameters: ["thinking", "stream_options"] });
    expect(buildParams(card, { thinking: false, seed: 1, streamUsage: true })).toEqual({
      thinking: false,
      stream_options: { include_usage: true },
    });
  });
});

describe("escapeThinkTags", () => {
  it("escapes opening and closing tags in any case", () => {
    expect(escapeThinkTags("<think>x</THINK> < think >")).toBe("&lt;think&gt;x&lt;/think&gt; &lt;think&gt;");
  });
});
