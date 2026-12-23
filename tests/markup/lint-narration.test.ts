import { describe, expect, it } from "vitest";
import { lintExplainer } from "../../src/markup/lint";
import { parseExplainer } from "../../src/markup/parse";

const intro = (lang: string, text: string) =>
  `<item anchor="a" title="T" text="t"></item><say lang="${lang}" title="T" text="${text}"/>
<followup prompt="1"/><followup prompt="2"/>`;
const issues = (xml: string) => lintExplainer(parseExplainer(xml));
const msgs = (xml: string, level: "error" | "warning") =>
  issues(xml)
    .filter((i) => i.level === level)
    .map((i) => i.message);

describe("narration lint", () => {
  it("accepts links", () => {
    expect(issues(intro("en-US", "[Hi](#a) there"))).toEqual([]);
  });
  it("rejects bracketed stage directions but not links", () => {
    const e = msgs(intro("en-US", "[Hi](#a) [laughs] ok [pause]"), "error");
    expect(e).toHaveLength(2);
    expect(e[0]).toMatch(/bracketed stage directions are not spoken by the voice engine; remove \[laughs\]/);
    expect(e[1]).toMatch(/remove \[pause\]/);
  });
  it("rejects SSML", () => {
    expect(msgs(intro("en-US", "[Hi](#a) <break time='1s'/>"), "error").join()).toMatch(/SSML/);
  });
  it("allows digits in any language", () => {
    expect(issues(intro("tr-TR", "[Merhaba](#a) 2024 yılı"))).toEqual([]);
  });
});

const scene = (body: string) => `<item type="scene" anchor="s" title="T" text="t">
<item anchor="st1" title="one"/>
<![CDATA[<div data-composition-id="s" data-width="960" data-height="540"></div>
<script>const tl = gsap.timeline({paused:true}); tl.addLabel("st1"); ${body}
window.__timelines["s"] = tl;</script>]]></item>
<say lang="en-US" title="T" text="[Hi](#s) [one](#st1)"/>
<followup prompt="1"/><followup prompt="2"/>`;

describe("scene lint", () => {
  it.each([
    ["fetch('x')", /fetch/],
    ["import('x')", /import/],
    ["document.body.innerHTML='<img src=\"https://x.io/a.png\">'", /external URL/],
    ["document.head.innerHTML='<style>@keyframes a{}</style>'", /@keyframes/],
    ["document.head.innerHTML='<style>.a{transition: all 1s}</style>'", /transition/],
    ["setTimeout(()=>{},1)", /timers/],
  ])("flags %s", (body, re) => {
    expect(msgs(scene(body), "error").join()).toMatch(re);
  });
  it("accepts a clean scene", () => {
    expect(msgs(scene("tl.to('div',{x:10});"), "error")).toEqual([]);
  });
});

describe("scene lint scoping", () => {
  const prose = (text: string, extra = "") => `<item type="scene" anchor="s" title="T" text="t">
<item anchor="st1" title="one"/>
<![CDATA[<div data-composition-id="s" data-width="960" data-height="540"><p>${text}</p></div>${extra}
<script>const tl = gsap.timeline({paused:true}); tl.addLabel("st1");
window.__timelines["s"] = tl;</script>]]></item>
<say lang="en-US" title="T" text="[Hi](#s) [one](#st1)"/>
<followup prompt="1"/><followup prompt="2"/>`;
  const errs = (xml: string) => msgs(xml, "error");

  it("does not flag prose that mentions import, fetch, transition or keyframes", () => {
    const text = "we import data from CSV. Phase transition: solid. fetch (the ball). @keyframes are cool";
    expect(errs(prose(text))).toEqual([]);
  });
  it("still flags real violations in script and style", () => {
    expect(errs(prose("x", "<script>import x from 'y'; fetch('/a'); setTimeout(f,1)</script>")).join()).toMatch(
      /timers[\s\S]*fetch[\s\S]*import/,
    );
    expect(errs(prose("x", "<style>.a{transition: all 1s} @keyframes k{}</style>")).join()).toMatch(
      /transition[\s\S]*keyframes|keyframes[\s\S]*transition/,
    );
    expect(errs(prose("x", '<div style="transition: opacity 1s"></div>')).join()).toMatch(/transition/);
    expect(errs(prose("x", '<img src="https://a.b/c.png">')).join()).toMatch(/external URL/);
    expect(errs(prose("x", "<style>.a{background:url(https://a.b/c)}</style>")).join()).toMatch(/external URL/);
    expect(errs(prose("x", "<script>const m = await import('./m.js')</script>")).join()).toMatch(/import/);
  });
  it("ignores URLs in prose and script code in HTML comments", () => {
    expect(errs(prose("see https://example.com and src=https://x", "<!-- <script>fetch('a')</script> -->"))).toEqual(
      [],
    );
  });
});

describe("SSML detection shape", () => {
  it("allows a bare less-than but rejects tag-like text", () => {
    expect(msgs(intro("en-US", "[Hi](#a) if a<b, ok"), "error")).toEqual([]);
    expect(msgs(intro("en-US", "[Hi](#a) <break time='1s'/>"), "error").join()).toMatch(/SSML/);
    expect(msgs(intro("en-US", "[Hi](#a) <p>x</p>"), "error").join()).toMatch(/SSML/);
  });
});

describe("scene step anchors with regex metacharacters", () => {
  const withStep = (anchor: string, label: string) => `<item type="scene" anchor="s" title="T" text="t">
<item anchor="${anchor}" title="one"/>
<![CDATA[<div data-composition-id="s" data-width="960" data-height="540"></div>
<script>const tl = gsap.timeline({paused:true}); tl.addLabel("${label}");
window.__timelines["s"] = tl;</script>]]></item>
<say lang="en-US" title="T" text="[Hi](#s) there"/>
<followup prompt="1"/><followup prompt="2"/>`;

  it("does not throw and matches the label literally", () => {
    const e = msgs(withStep("step(1", "step(1"), "error");
    expect(e.some((m) => m.includes("tl.addLabel"))).toBe(false);
    expect(e).toContain('Anchor "step(1" must use only ASCII letters, digits, "-" or "_"');
  });

  it("does not treat metacharacters as a pattern", () => {
    const e = msgs(withStep("st.p", "stop"), "error");
    expect(e).toContain('Step "st.p" has no matching tl.addLabel("st.p")');
  });
});
