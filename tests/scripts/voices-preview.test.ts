import { describe, expect, it } from "vitest";
import { displayName, parsePreviewArgs, previewPath, previewText } from "../../scripts/voices/preview";
import { VOICES } from "../../src/shared/voices";

describe("voice preview helpers", () => {
  it("builds a short Turkish sample", () => {
    const text = previewText("Ece");
    expect(text.startsWith("Merhaba, ben Ece.")).toBe(true);
    expect(text).toContain("Ak\u0131c\u0131");
    expect(text.split(/\s+/).length).toBeLessThanOrEqual(10);
  });
  it("maps voices to output paths", () => {
    expect(previewPath("/r", "kaan")).toBe("/r/public/voice-previews/kaan.mp3");
  });
  it("capitalizes display names", () => {
    expect(displayName("deniz")).toBe("Deniz");
  });
  it("parses flags", () => {
    expect(parsePreviewArgs([])).toEqual({ voices: VOICES, force: false });
    expect(parsePreviewArgs(["--force", "--voice", "emre"])).toEqual({ voices: ["emre"], force: true });
    expect(() => parsePreviewArgs(["--voice", "x"])).toThrow(/Unknown voice/);
    expect(() => parsePreviewArgs(["--voice"])).toThrow(/Unknown voice/);
  });
});
