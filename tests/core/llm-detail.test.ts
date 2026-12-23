import { describe, expect, it } from "vitest";
import { formatLlmDetail } from "../../src/core/llm-detail";

describe("llm detail", () => {
  it("formats every phase", () => {
    expect(formatLlmDetail({ phase: "waiting" })).toBe("waiting");
    expect(formatLlmDetail({ phase: "reasoning", chars: 12 })).toBe("reasoning:12");
    expect(formatLlmDetail({ phase: "writing", chars: 7.9 })).toBe("writing:7");
  });
});
