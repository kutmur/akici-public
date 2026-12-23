import { describe, expect, it } from "vitest";
import { VOICE_KEY, loadVoice, saveVoice } from "../../../src/web/lib/voice-pref";
import { DEFAULT_VOICE } from "../../../src/shared/voices";

function fake(initial: Record<string, string> = {}) {
  const m = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    m,
  };
}
const throwing = {
  getItem: (): string | null => {
    throw new Error("denied");
  },
  setItem: (): void => {
    throw new Error("denied");
  },
};

describe("voice-pref", () => {
  it("defaults when empty or unknown", () => {
    expect(loadVoice(fake())).toBe(DEFAULT_VOICE);
    expect(loadVoice(fake({ [VOICE_KEY]: "nope" }))).toBe(DEFAULT_VOICE);
  });
  it("round-trips a valid voice", () => {
    const s = fake();
    saveVoice("kaan", s);
    expect(s.m.get("akici.voice")).toBe("kaan");
    expect(loadVoice(s)).toBe("kaan");
  });
  it("survives throwing storage", () => {
    expect(loadVoice(throwing)).toBe(DEFAULT_VOICE);
    expect(() => saveVoice("emre", throwing)).not.toThrow();
  });
});
