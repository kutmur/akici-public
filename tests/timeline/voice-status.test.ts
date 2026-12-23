import { describe, expect, it } from "vitest";
import { CachedVoice, voiceStatus } from "../../src/timeline/voice";

describe("voiceStatus", () => {
  it("says word timing is estimated, not timestamped", () => {
    const voice = new CachedVoice(null);
    voice.stats.voiced = 2;
    voice.voices.add("ece");
    expect(voiceStatus(voice)).toBe("Voice: ece · word timing estimated");
  });
});
