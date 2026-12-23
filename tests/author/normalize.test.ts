import { describe, expect, it } from "vitest";
import { normalizeMarkup } from "../../src/author/normalize";
import { slugify } from "../../src/author/saver";
import { checkXml } from "../../src/author/stream";
import { anchorsOf, lintExplainer } from "../../src/markup/lint";
import { parseExplainer } from "../../src/markup/parse";
import { parseNarration } from "../../src/timeline/narration";
import { loadExplainerXml } from "../support/fixtures";

const lint = (xml: string) => lintExplainer(parseExplainer(xml)).map((i) => i.message);

const generated = `
<item anchor="giris" title="Türkçe Heceleme" text="Kelimeleri hecelere ayırma."></item>
<say lang="tr-TR" title="Giriş" text="Merhaba! Bu sunumda [hecelemeyi](#giris) göreceğiz. Önce [kuralları](#kurallar), sonra [kodu](#kod) inceleyeceğiz."/>
<item layout="ul" anchor="kurallar" title="Kurallar" text="İki kural">
<item anchor="k1" title="Her hecede bir ünlü"/>
<item anchor="k2" title="Ünsüzler dağılır"/>
</item>
<say lang="tr-TR" title="Kurallar" text="Şimdi [kurallara](#kurallar) bakalım: [birinci](#k1) ve [ikinci](#k2). Sonra [koda](#kod) geçeceğiz."/>
<item type="code" anchor="kod" title="Kod" text="Örnek" language="javascript" filename="h.js"><![CDATA[
function hecele(k) {
  const unluler = "aeıioöuü";
  return k;
}
]]></item>
<say lang="tr-TR" title="Kod" text="[Bu kod](#kod) [bir fonksiyon tanımlar](#kod:L3 'function hecele'), [ünlüleri tutar](#kod:L9 'const unluler') ve [sonucu döndürür](#kod:L2 'return k')."/>
<followup prompt="Bir?"/>
<followup prompt="İki?"/>
<followup prompt="Üç?"/>
`.trim();

describe("normalizeMarkup", () => {
  it("starts from markup with the usual model mistakes", () => {
    const msgs = lint(generated);
    expect(msgs).toContain("Say 1 should open with a link to its slide");
    expect(msgs).toContain('Link "#kurallar" points at another slide');
    expect(msgs).toContain("Expected 2 follow-ups, found 3");
    expect(msgs.some((m) => m.startsWith("Line ref") || m.startsWith("Selector"))).toBe(true);
  });

  it("fixes all of them", () => {
    const out = normalizeMarkup(generated);
    expect(lint(out)).toEqual([]);
    expect(out).toContain("[Merhaba!](#giris)");
    expect(out).toContain("Önce kuralları, sonra kodu inceleyeceğiz.");
    expect(out).toContain("(#kod:L1 'function hecele')");
    expect(out).toContain("(#kod:L2 'const unluler')");
    expect(out).toContain("(#kod:L3 'return k')");
    expect(out.match(/<followup/g)).toHaveLength(2);
  });

  it("leaves clean markup unchanged", () => {
    const clean = normalizeMarkup(generated);
    expect(normalizeMarkup(clean)).toBe(clean);
  });

  it("drops a code quote that appears nowhere, keeping the link", () => {
    const out = normalizeMarkup(generated.replace("'return k'", "'nope'"));
    expect(out).toContain("[sonucu döndürür](#kod)");
    expect(lint(out)).toEqual([]);
  });
});

describe("bracketed stage directions", () => {
  const withSay = (text: string) =>
    `<item type="code" anchor="kod" title="Kod" text="Örnek" language="javascript" filename="h.js"><![CDATA[
function hecele(k) {
  return k;
}
]]></item>
<say lang="tr-TR" title="Kod" text="${text}"/>
<followup prompt="Bir?"/>
<followup prompt="İki?"/>`;
  const sayOf = (xml: string) => parseExplainer(xml).slides[0]?.says[0]?.text ?? "";
  const stage = (xml: string) => lint(xml).filter((m) => m.includes("bracketed stage directions"));
  const errors = (xml: string) =>
    lintExplainer(parseExplainer(xml))
      .filter((i) => i.level === "error")
      .map((i) => i.message);

  it("are rejected by the lint before normalizing", () => {
    expect(stage(withSay("[Bu kod](#kod) bir fonksiyon. [Bu kod] sonucu döndürür."))).toHaveLength(1);
  });

  it("keep the words of [Bu kod] at the start", () => {
    const out = normalizeMarkup(withSay("[Bu kod] bir fonksiyon tanımlar."));
    expect(stage(out)).toEqual([]);
    expect(sayOf(out)).toBe("[Bu](#kod) kod bir fonksiyon tanımlar.");
  });

  it("keep the words of [Bu kod] in the middle", () => {
    const out = normalizeMarkup(withSay("[Fonksiyon](#kod) tanımlanır, [Bu kod] sonucu döndürür."));
    expect(stage(out)).toEqual([]);
    expect(sayOf(out)).toBe("[Fonksiyon](#kod) tanımlanır, Bu kod sonucu döndürür.");
  });

  it("keep the words of [Bu kod] at the end", () => {
    const out = normalizeMarkup(withSay("[Fonksiyon](#kod) sonucu döndürür. [Bu kod]"));
    expect(stage(out)).toEqual([]);
    expect(sayOf(out)).toBe("[Fonksiyon](#kod) sonucu döndürür. Bu kod");
  });

  it("drop empty brackets and the sentence they leave behind", () => {
    const out = normalizeMarkup(withSay("[Fonksiyon](#kod) tanımlanır.  [ ]. Sonra [] biter ."));
    expect(stage(out)).toEqual([]);
    expect(sayOf(out)).toBe("[Fonksiyon](#kod) tanımlanır. Sonra biter.");
  });

  it("turn a malformed link to a local anchor into a slide link", () => {
    const out = normalizeMarkup(withSay("[Bu kod](#kod:L1-L2) sonucu döndürür."));
    expect(errors(out)).toEqual([]);
    expect(sayOf(out)).toBe("[Bu kod](#kod) sonucu döndürür.");
  });

  it("handle entity-encoded brackets", () => {
    const out = normalizeMarkup(withSay("[Fonksiyon](#kod) &#91;Bu kod&#93; sonucu döndürür."));
    expect(stage(out)).toEqual([]);
    expect(sayOf(out)).toBe("[Fonksiyon](#kod) Bu kod sonucu döndürür.");
  });

  it("keep legitimate slide and code links intact", () => {
    const text =
      "[Bu kod](#kod) [bir fonksiyon tanımlar](#kod:L1 'function hecele') ve [döndürür](#kod:L2 'return k').";
    const out = normalizeMarkup(withSay(text));
    expect(sayOf(out)).toBe(text);
    expect(errors(out)).toEqual([]);
  });
});

describe("checkXml", () => {
  it("strips code fences and chatter, then normalizes", () => {
    const res = checkXml("Here you go:\n```xml\n" + generated + "\n```");
    expect(res.valid).toBe(true);
    expect(res.warnings).toEqual([]);
  });

  it("still rejects the old <explainer><slides> format", () => {
    expect(checkXml(`<explainer><slides><slide type="intro"><title>T</title></slide></slides></explainer>`).valid).toBe(
      false,
    );
  });
});

describe("slugify", () => {
  it("keeps Turkish titles readable", () => {
    expect(slugify("Türkçe Bir Kelime Nasıl Hecelenir?")).toBe("turkce-bir-kelime-nasil-hecelenir");
    expect(slugify("İkili Sayılar & Öğrenme")).toBe("ikili-sayilar-ogrenme");
  });
});

const nonAscii = `
<item anchor="giris" title="Giriş" text="Kütle hesabı."></item>
<say lang="tr-TR" title="Giriş" text="[Merhaba](#giris), kütleyi hesaplayacağız."/>
<item type="code" anchor="kütle-hesabi" title="Kütle" text="Kod" language="python" filename="k.py"><![CDATA[
r = 2
m = 4 * r
]]></item>
<say lang="tr-TR" title="Kütle" text="[Bu kod] [yarıçapı tanımlar](#kütle-hesabi:L1 'r = 2') ve [kütleyi hesaplar](#kütle-hesabi:L2 'm = 4')."/>
<item type="scene" anchor="büyüme" title="Büyüme" text="Animasyon">
<item anchor="adım" title="Adım"/>
<![CDATA[<div data-composition-id="b\u00fcy\u00fcme" data-width="960" data-height="540"></div><script>
const tl = gsap.timeline({ paused: true });
tl.addLabel("adım");
window.__timelines["büyüme"] = tl;
</script>]]></item>
<say lang="tr-TR" title="Büyüme" text="Burada [adım](#adım) var."/>
<followup prompt="Bir?"/>
<followup prompt="İki?"/>
`.trim();

describe("non-ASCII anchors (real Gemini output)", () => {
  const xml = nonAscii;

  it("are rejected by the lint before normalizing", () => {
    const msgs = lint(xml);
    expect(msgs).toContain('Anchor "kütle-hesabi" must use only ASCII letters, digits, "-" or "_"');
    expect(msgs.some((m) => m.includes("bracketed stage directions"))).toBe(true);
  });

  it("are renamed to ASCII slugs in anchors, links and scene labels", () => {
    const out = normalizeMarkup(xml);
    expect(out).toContain('anchor="kutle-hesabi"');
    expect(out).toContain("(#kutle-hesabi:L1 'r = 2')");
    expect(out).toContain('anchor="adim"');
    expect(out).toContain('tl.addLabel("adim")');
    expect(out).toContain('data-composition-id="buyume"');
    expect(out).toContain('window.__timelines["buyume"]');
    expect(out).not.toContain("#kütle-hesabi");
    expect(out).toContain('title="Kütle"');
  });

  it("pass the check after normalizing", () => {
    const res = checkXml(xml);
    expect(res.error).toBeUndefined();
    expect(res.valid).toBe(true);
  });
});

describe("non-ASCII link targets next to ASCII anchors", () => {
  const xml = `<item anchor="kutle" title="Kütle" text="Kütle."></item>
<say lang="tr-TR" title="Kütle" text="[Kütle](#kütle) bir ölçüdür, [büyük kütle](#Kütle) daha ağırdır."/>
<item type="code" anchor="kod" title="Kod" text="Kod" language="python" filename="k.py"><![CDATA[
m = 4
]]></item>
<say lang="tr-TR" title="Kod" text="[Bu kod](#kod) [kütleyi tanımlar](#köd:L1 'm = 4')."/>
<followup prompt="Bir?"/>
<followup prompt="İki?"/>`;
  const says = (out: string) => parseExplainer(out).slides.map((sl) => sl.says[0]?.text ?? "");

  it("are rejected by the lint before normalizing", () => {
    expect(lint(xml).some((m) => m.includes("bracketed stage directions"))).toBe(true);
  });

  it("are mapped to the local anchor with the same slug, keeping the link", () => {
    const out = normalizeMarkup(xml);
    expect(says(out)).toEqual([
      "[Kütle](#kutle) bir ölçüdür, [büyük kütle](#kutle) daha ağırdır.",
      "[Bu kod](#kod) [kütleyi tanımlar](#kod:L1 'm = 4').",
    ]);
    expect(lint(out)).toEqual([]);
  });

  it("drop only the link when no local anchor has the slug", () => {
    const out = normalizeMarkup(xml.replace("(#Kütle)", "(#kğ)"));
    expect(says(out)[0]).toBe("[Kütle](#kutle) bir ölçüdür, büyük kütle daha ağırdır.");
  });
});

describe("data-anchor inside scene HTML", () => {
  const xml = `<item type="scene" anchor="sahne" title="Sahne" text="t">
<item anchor="adim" title="Adım"/>
<![CDATA[<div data-composition-id="sahne" data-width="960" data-height="540"><p data-anchor="büyük kutu">x</p></div>
<script>const tl = gsap.timeline({ paused: true }); tl.addLabel("adim");
window.__timelines["sahne"] = tl;</script>]]></item>
<say lang="tr-TR" title="Sahne" text="[Sahne](#sahne) ve [adım](#adim)."/>
<followup prompt="Bir?"/>
<followup prompt="İki?"/>`;

  it("is not collected or renamed as an anchor", () => {
    const out = normalizeMarkup(xml);
    expect(out).toBe(xml);
    expect(out).toContain('data-anchor="büyük kutu"');
    expect(lintExplainer(parseExplainer(out)).filter((i) => i.level === "error")).toEqual([]);
  });

  it("does not take a slug away from a real anchor", () => {
    const withData = xml.replace('data-anchor="büyük kutu"', 'data-anchor="adim"').replace(/adim/g, "adım");
    const out = normalizeMarkup(withData);
    expect(out).toContain('<item anchor="adim"');
    expect(out).toContain('tl.addLabel("adim")');
    expect(out).toContain("[adım](#adim)");
  });
});

describe("normalized markup always links cleanly", () => {
  const cases: [string, string][] = [
    ["generated", generated],
    ["non-ASCII anchors", nonAscii],
    [
      "non-ASCII target",
      `<item anchor="kutle" title="K" text="k"></item>
<say lang="tr-TR" title="K" text="[Kütle](#kütle) ve [Bu] ölçü."/>
<followup prompt="Bir?"/>
<followup prompt="İki?"/>`,
    ],
    ["how-the-player-works", loadExplainerXml("how-the-player-works")],
    ["oynatici-tr", loadExplainerXml("oynatici-tr")],
  ];
  const forbidden = /unknown anchor|must use only ASCII|bracketed stage directions/;

  it.each(cases)("%s", (_name, input) => {
    const out = normalizeMarkup(input);
    const ex = parseExplainer(out);
    const bad = lintExplainer(ex)
      .filter((i) => i.level === "error" && forbidden.test(i.message))
      .map((i) => i.message);
    expect(bad).toEqual([]);

    const anchors = new Set(ex.slides.flatMap((sl) => anchorsOf(sl)));
    for (const slide of ex.slides)
      for (const say of slide.says)
        for (const link of parseNarration(say.text).links) expect(anchors).toContain(link.anchor);
    expect(normalizeMarkup(out)).toBe(out);
  });
});
