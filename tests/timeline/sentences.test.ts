import { describe, expect, it } from "vitest";
import { splitSentences } from "../../src/timeline/sentences";

const split = (text: string, max?: number) => splitSentences(text.split(" "), max).map((s) => s.text);

describe("splitSentences", () => {
  it("splits after . ! ? … and :", () => {
    expect(
      split("Bu bir deneme cümlesi. Bu ise ikinci cümle! Peki üçüncü cümle nerede? İşte tam burada duruyor…"),
    ).toEqual([
      "Bu bir deneme cümlesi.",
      "Bu ise ikinci cümle!",
      "Peki üçüncü cümle nerede?",
      "İşte tam burada duruyor…",
    ]);
    expect(split("Üç şey var: birincisi hız, ikincisi güven.")).toEqual([
      "Üç şey var:",
      "birincisi hız, ikincisi güven.",
    ]);
  });

  it("splits after closing quotes and parentheses", () => {
    expect(split('Dedi ki "hemen gel." Sonra kapıyı kapattı (sessizce.) Ve sonra hemen gitti.')).toEqual([
      'Dedi ki "hemen gel."',
      "Sonra kapıyı kapattı (sessizce.)",
      "Ve sonra hemen gitti.",
    ]);
  });

  it.each([
    ["Dr. Ayşe Yılmaz bugün geldi. Sonra gitti de hemen.", 2],
    ["Prof. Dr. Ahmet Bey konuştu. Herkes dinledi onu.", 2],
    ["Elma, armut vb. meyveler çok güzel. Bunları çok seviyorum.", 2],
    ["Örn. bu kural geçerli değildir. Başka kural var.", 2],
    ["Bu A. Yılmaz tarafından yazıldı. İkinci cümle burada.", 2],
    ["Kitap No. 5 çok güzel. Gerçekten çok güzel.", 2],
    ["Şirket T.C. Merkez Bankası ile görüştü. Anlaştılar hemen sonra.", 2],
    ["Biz 3. sınıfta okuyoruz hâlâ. Sen kaçıncı sınıftasın?", 2],
  ])("does not split inside abbreviations: %s", (text, count) => {
    expect(split(text)).toHaveLength(count);
  });

  it("splits after a trailing abbreviation only when an uppercase word follows", () => {
    expect(split("Kedi köpek vb. Sonra hepsi gitti.")).toHaveLength(2);
    expect(split("Kedi köpek vb. hepsi gitti şimdi.")).toHaveLength(1);
  });

  it("keeps decimals and times intact", () => {
    expect(split("Sonuç 3,5 oldu ve saat 10:30 idi bence.")).toHaveLength(1);
    expect(split("Değer 3.5 olarak ölçüldü sonra. Bitti artık gerçekten.")).toHaveLength(2);
  });

  it("merges pieces shorter than three words into the previous one", () => {
    expect(split("Bu uzun bir cümle olmuş. Evet. Sonra başka bir cümle geldi.")).toEqual([
      "Bu uzun bir cümle olmuş. Evet.",
      "Sonra başka bir cümle geldi.",
    ]);
  });

  it("merges a short first piece into the next", () => {
    expect(split("Merhaba. Bugün size bir şey anlatacağım.")).toEqual(["Merhaba. Bugün size bir şey anlatacağım."]);
  });

  it("reports word ranges that tile the input", () => {
    const words = "Bir iki üç dört. Beş altı yedi sekiz.".split(" ");
    expect(splitSentences(words)).toEqual([
      { startWord: 0, endWord: 4, text: "Bir iki üç dört." },
      { startWord: 4, endWord: 8, text: "Beş altı yedi sekiz." },
    ]);
  });

  it("caps a very long sentence at the character limit, preferring commas", () => {
    const part = "kelime ".repeat(30).trim();
    const text = `${part}, ${part}, ${part}, ${part}.`;
    const out = split(text, 400);
    expect(out.length).toBeGreaterThan(1);
    expect(out.every((s) => s.length <= 400)).toBe(true);
    expect(out[0].endsWith(",")).toBe(true);
    expect(out.join(" ")).toBe(text);
  });

  it("splits at a word boundary when there is no comma", () => {
    const text = "kelime ".repeat(200).trim() + ".";
    const out = split(text, 500);
    expect(out.every((s) => s.length <= 500)).toBe(true);
    expect(out.join(" ")).toBe(text);
  });

  it("marks pieces cut mid-sentence by the cap, but not the last piece or a real sentence end", () => {
    const long = "kelime ".repeat(200).trim() + ".";
    const words = `${long} Bu da ikinci cumle.`.split(" ");
    const pieces = splitSentences(words, 500);
    expect(pieces.length).toBeGreaterThan(2);
    const last = pieces[pieces.length - 1];
    expect(last.text).toBe("Bu da ikinci cumle.");
    expect(last.cut).toBeUndefined();
    expect(pieces[pieces.length - 2].cut).toBeUndefined();
    expect(pieces.slice(0, -2).every((p) => p.cut === true)).toBe(true);
    pieces.forEach((p, i) => {
      if (i) expect(p.startWord).toBe(pieces[i - 1].endWord);
    });
    expect(pieces[pieces.length - 1].endWord).toBe(words.length);
  });

  it("handles empty input", () => {
    expect(splitSentences([])).toEqual([]);
  });
});
