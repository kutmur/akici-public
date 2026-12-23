import { describe, expect, it } from "vitest";
import { DEFAULT_VOICE, isVoiceId, VOICES, voicePreviewUrl } from "../../src/shared/voices";
import { TTS_VOICES } from "../../src/server/config";

describe("voices", () => {
  it("lists the four voices with ece as default", () => {
    expect([...VOICES]).toEqual(["deniz", "ece", "emre", "kaan"]);
    expect(DEFAULT_VOICE).toBe("ece");
    expect(TTS_VOICES).toBe(VOICES);
  });

  it("guards voice ids", () => {
    for (const v of VOICES) expect(isVoiceId(v)).toBe(true);
    for (const v of ["", "Ece", "zzz", null, undefined, 1, {}, ["ece"]]) expect(isVoiceId(v)).toBe(false);
  });

  it("builds preview urls", () => {
    expect(voicePreviewUrl("kaan")).toBe("/voice-previews/kaan.mp3");
  });
});
