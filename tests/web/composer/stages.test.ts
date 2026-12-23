import { describe, expect, it } from "vitest";
import { formatElapsed, stageOf } from "../../../src/web/features/composer/stages";

describe("composer stages", () => {
  it("maps statuses", () => {
    expect(stageOf("queued")).toBe("script");
    expect(stageOf("llm")).toBe("script");
    expect(stageOf("validating")).toBe("script");
    expect(stageOf("tts")).toBe("voice");
    expect(stageOf("assembling")).toBe("assemble");
    expect(stageOf("verifying")).toBe("verify");
  });
  it("formats elapsed", () => {
    expect(formatElapsed(0)).toBe("00:00");
    expect(formatElapsed(65_900)).toBe("01:05");
    expect(formatElapsed(-5)).toBe("00:00");
  });
});
