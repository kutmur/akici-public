import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { normalizeMarkup, sanitizeMarkup } from "../../src/author/normalize";
import { checkXml } from "../../src/author/stream";
import { lintExplainer } from "../../src/markup/lint";
import { parseExplainer } from "../../src/markup/parse";

const regress = (name: string) => readFileSync(new URL(`../fixtures/llm/regress/${name}`, import.meta.url), "utf8");

const code = `<item type="code" anchor="kod-ornegi" title="Kod" text="Ornek" language="python" filename="a.py"><![CDATA[
class Agent:
    def step(self):
        self.state["step"] += 1
]]></item>`;

const failingSay = `<say lang="tr-TR" title="Kod" text="[Bu kod](#kod-ornegi) calisir. Sonra [durum guncellenir](#kod-ornegi:L3 'self.state["step"] += 1') ve biter."/>`;

const doc = (...says: string[]) =>
  [
    `<item anchor="intro" title="Giris" text="Aciklama"></item>`,
    `<say lang="tr-TR" title="Giris" text="[Giris](#intro) burada."/>`,
    code,
    ...says,
    `<item layout="ul" anchor="liste" title="Liste" text="Iki">`,
    `<item anchor="a1" title="Bir"/>`,
    `<item anchor="a2" title="Iki"/>`,
    `</item>`,
    `<say lang="tr-TR" title="Liste" text="[Liste](#liste) icin [bir](#a1) ve [iki](#a2) vardir."/>`,
    `<followup prompt="Bir?"/>`,
    `<followup prompt="Iki?"/>`,
  ].join("\n");

describe("sanitizeMarkup", () => {
  it("escapes the raw quotes inside a say text and keeps the selector", () => {
    const out = sanitizeMarkup(failingSay);
    expect(out).toContain(`'self.state[&quot;step&quot;] += 1'`);
    const ex = parseExplainer(doc(failingSay));
    expect(ex.issues.length).toBeGreaterThan(0);
    const fixed = parseExplainer(doc(sanitizeMarkup(failingSay)));
    expect(fixed.issues).toEqual([]);
  });

  it("is idempotent", () => {
    const once = sanitizeMarkup(doc(failingSay));
    expect(sanitizeMarkup(once)).toBe(once);
    expect(normalizeMarkup(normalizeMarkup(doc(failingSay)))).toBe(normalizeMarkup(doc(failingSay)));
  });

  it("leaves well-formed input untouched", () => {
    const good = doc(
      `<say lang="tr-TR" title="Kod" text="[Bu kod](#kod-ornegi) calisir. [Durum](#kod-ornegi:L3 'self.state') &quot;tamam&quot; ve a > b."/>`,
    );
    expect(sanitizeMarkup(good)).toBe(good);
  });

  it("escapes quotes in titles of items and follow-ups", () => {
    const out = sanitizeMarkup(
      `<item anchor="x" title="Bir "tirnak" var" text="ok"/>\n<followup prompt="Ne "demek"?"/>`,
    );
    expect(out).toBe(
      `<item anchor="x" title="Bir &quot;tirnak&quot; var" text="ok"/>\n<followup prompt="Ne &quot;demek&quot;?"/>`,
    );
  });

  it("handles a multiline say value", () => {
    const out = sanitizeMarkup(
      `<say lang="tr-TR" title="K" text="[A](#a) says "hi"\nand more"/>\n<followup prompt="x"/>`,
    );
    expect(out).toContain(`says &quot;hi&quot;\nand more"/>`);
  });

  it("trims a selector that contains its own delimiter to the longest clean part", () => {
    const out = sanitizeMarkup(
      `<say lang="tr-TR" title="K" text="[A](#kod-ornegi) ve [yaz](#kod-ornegi:L3 'print('merhaba dunya')') bitti."/>`,
    );
    expect(out).toContain(`(#kod-ornegi:L3 'merhaba dunya') bitti.`);
    expect(sanitizeMarkup(out)).toBe(out);
  });

  it("repairs a stray closing tag after CDATA", () => {
    expect(sanitizeMarkup("<![CDATA[\nx\n]]></text></item>")).toBe("<![CDATA[\nx\n]]></item>");
  });
});

describe("normalizeMarkup owners", () => {
  it("keeps every other say on its own slide when one say is unreadable", () => {
    const broken = `<say lang="tr-TR" title="Kod" text="[Bu kod](#kod-ornegi) say "a" and "b" here" extra"/>`;
    const checked = checkXml(doc(broken));
    expect(checked.warnings.join("\n")).not.toMatch(/never linked|another slide/);
    const ex = parseExplainer(checked.xml);
    expect(ex.slides.map((s) => s.says.length)).toEqual([1, 1, 1]);
    expect(lintExplainer(ex).filter((i) => i.message.includes("never linked"))).toEqual([]);
  });

  it("does not shift owners when a say is dropped by the parser", () => {
    const dropped = `<say lang=tr-TR title="Kod" text="[Bu kod](#kod-ornegi) bitti."/>`;
    const xml = normalizeMarkup(doc(dropped));
    expect(xml).toContain(`<say lang="tr-TR" title="Giris" text="[Giris](#intro) burada."/>`);
    expect(xml).toContain(`text="[Liste](#liste) icin [bir](#a1) ve [iki](#a2) vardir."`);
    expect(xml).toContain(dropped);
    expect(checkXml(xml).warnings.join("\n")).not.toMatch(/never linked|another slide/);
  });
});

describe("regression fixtures", () => {
  it("quote inside a code selector is valid without any LLM call", () => {
    const checked = checkXml(regress("quote-in-selector.xml"));
    expect(checked.errors).toEqual([]);
    expect(checked.valid).toBe(true);
    expect(checked.warnings.filter((w) => /never linked|another slide/.test(w))).toEqual([]);
  });

  it("stray closing tag after CDATA is valid without any LLM call", () => {
    const checked = checkXml(regress("stray-close-tag.xml"));
    expect(checked.errors).toEqual([]);
    expect(checked.valid).toBe(true);
  });
});

const cdataBodies = (xml: string) => [...xml.matchAll(/<!\[CDATA\[([\s\S]*?)\]\]>/g)].map((m) => m[1]);

const jsxEffect = `import { useEffect, useState } from "react";

export function Timer({ step }) {
  const [n, setN] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setN((v) => v + step), 1000);
    return () => clearInterval(id);
  }, [step]);
  return <item title="x" key={n} className="a">{n}</item>;
}
`;

const cdataCases: Array<[string, string]> = [
  ["jsx item with braces", `const a = <item title="x" key={i}>hi</item>;\n`],
  ["say with inner quotes", `const b = '<say text="a "b" c">';\n`],
  ["item with handler", `const c = <item class="a" onclick={go}>go</item>;\n`],
  [
    "quotes and closers in strings",
    `const d = "\\"";\nconst e = 'text="';\nconst f = "</item>";\nconst g = "<say lang=x text=\\"y>";\n`,
  ],
  ["react useEffect", jsxEffect],
];

const withCode = (body: string) =>
  [
    `<item anchor="intro" title="Giris" text="Aciklama"></item>`,
    `<say lang="tr-TR" title="Giris" text="[Giris](#intro) burada."/>`,
    `<item type="code" anchor="kod" title="Kod" text="Ornek" language="jsx" filename="a.jsx"><![CDATA[`,
    body,
    `]]></item>`,
    `<say lang="tr-TR" title="Kod" text="[Bu kod](#kod) calisir ve "tamam" der."/>`,
    `<followup prompt="Bir?"/>`,
    `<followup prompt="Iki?"/>`,
  ].join("\n");

describe("CDATA is never touched", () => {
  it.each(cdataCases)("keeps the body byte-identical: %s", (_name, body) => {
    const xml = withCode(body);
    const sanitized = sanitizeMarkup(xml);
    expect(cdataBodies(sanitized)).toEqual(cdataBodies(xml));
    expect(sanitized).toContain("&quot;tamam&quot;");
    const normalized = normalizeMarkup(xml);
    expect(cdataBodies(normalized)).toEqual(cdataBodies(xml));
    expect(sanitizeMarkup(sanitized)).toBe(sanitized);
    expect(normalizeMarkup(normalized)).toBe(normalized);
  });

  it("does not drop a followup-looking line or stray closer inside CDATA", () => {
    const body = `const x = "<followup prompt=\\"a\\"/>";\nconst y = "]]";`;
    const xml = withCode(body).replace(
      `<followup prompt="Bir?"/>\n<followup prompt="Iki?"/>`,
      `<followup prompt="Bir?"/>\n<followup prompt="Iki?"/>\n<followup prompt="Uc?"/>`,
    );
    const out = normalizeMarkup(xml);
    expect(cdataBodies(out)).toEqual(cdataBodies(withCode(body)));
    expect(out).not.toContain("Uc?");
  });

  it("is valid markup after checkXml for a JSX code slide", () => {
    const checked = checkXml(
      withCode(jsxEffect).replace(
        'text="[Bu kod](#kod) calisir ve "tamam" der."',
        `text="[Bu kod](#kod) [efekti kurar](#kod:L5 'useEffect') ve temizler."`,
      ),
    );
    expect(checked.errors).toEqual([]);
    expect(cdataBodies(checked.xml)).toEqual(cdataBodies(withCode(jsxEffect)));
  });
});

describe("selector trimming", () => {
  it("does not rewrite a valid selector or later parentheses", () => {
    const say = `<say lang="tr-TR" title="K" text="[a](#c:L3 'x') then (see 'foo') ok"/>`;
    expect(sanitizeMarkup(say)).toBe(say);
  });

  it("does not run past the broken link into later narration", () => {
    const say = `<say lang="tr-TR" title="K" text="[a](#c:L3 'print('merhaba')') sonra (bkz 'y') bitti"/>`;
    expect(sanitizeMarkup(say)).toBe(`<say lang="tr-TR" title="K" text="[a](#c:L3 'merhaba') sonra (bkz 'y') bitti"/>`);
  });
});

describe("sanitizer is linear", () => {
  it("handles 40 KB of repeated say openers", () => {
    const xml = '<say text="'.repeat(Math.ceil(40000 / 11));
    const t = performance.now();
    sanitizeMarkup(xml);
    expect(performance.now() - t).toBeLessThan(1000);
  });

  it("handles a single 40 KB unclosed value", () => {
    const xml = `<say lang="tr-TR" text="${"a b ".repeat(10000)}`;
    const t = performance.now();
    sanitizeMarkup(xml);
    expect(performance.now() - t).toBeLessThan(1000);
  });

  it("handles 40 KB of repeated selector openers", () => {
    const xml = `<say text="${"[a](#c:L1 'x".repeat(4000)}"/>`;
    const t = performance.now();
    sanitizeMarkup(xml);
    expect(performance.now() - t).toBeLessThan(1000);
  });
});

describe("idempotence", () => {
  it.each(["quote-in-selector.xml", "stray-close-tag.xml"])("normalizes %s idempotently", (name) => {
    const once = normalizeMarkup(regress(name));
    expect(normalizeMarkup(once)).toBe(once);
    expect(sanitizeMarkup(once)).toBe(once);
  });
});

describe("owner mapping edge cases", () => {
  it("leaves a say before the first item alone", () => {
    const early = `<say lang="tr-TR" title="E" text="[Erken](#intro) say."/>`;
    const xml = normalizeMarkup(`${early}\n${doc()}`);
    expect(xml.startsWith(early)).toBe(true);
  });

  it("keeps child links on a slide with nested items", () => {
    const xml = normalizeMarkup(doc());
    expect(xml).toContain("[bir](#a1) ve [iki](#a2)");
  });

  it("pins the current behaviour for an unreadable top-level item", () => {
    const unsupported = `<item type="mystery" anchor="u" title="U" text=""></item>`;
    const say = `<say lang="tr-TR" title="U" text="bos [nope](#nowhere) metin"/>`;
    const xml = normalizeMarkup(`${doc()}\n${unsupported}\n${say}`);
    expect(xml).toContain(say);
    expect(xml).toContain('text="[Giris](#intro) burada."');
  });
});
