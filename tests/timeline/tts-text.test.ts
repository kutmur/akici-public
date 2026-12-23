import { describe, expect, it } from "vitest";
import { parseNarration } from "../../src/timeline/narration";
import { spokenText } from "../../src/timeline/tts-text";

describe("spokenText", () => {
  it("removes link markup and joins words with single spaces", () => {
    expect(spokenText("[Dağıtıcı](#lb)   istekleri [yönlendirir](#route), hızlıca.")).toBe(
      "Dağıtıcı istekleri yönlendirir, hızlıca.",
    );
  });

  it("keeps punctuation on the words", () => {
    const say = "Evet — hayır; belki... (belki!) “tamam”?! Olur: 'peki'.";
    expect(spokenText(say)).toBe(say);
  });

  it("keeps Turkish letters", () => {
    expect(spokenText("Çağrı İstanbul'da şüphesiz ığdır'a gitti.")).toBe("Çağrı İstanbul'da şüphesiz ığdır'a gitti.");
  });

  it("keeps digits as written", () => {
    expect(spokenText("2026 yılında %50 arttı, 3,14 ve 1.000 oldu.")).toBe(
      "2026 yılında %50 arttı, 3,14 ve 1.000 oldu.",
    );
  });

  it("is the narration words joined by a space", () => {
    const say = "[Sunucu çöktü](#srv), şimdi 3 kez.";
    expect(spokenText(say)).toBe(parseNarration(say).words.join(" "));
  });
});
