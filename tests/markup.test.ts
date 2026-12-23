import { describe, expect, it } from "vitest";
import { parseExplainer, parseMarkup } from "../src/markup/parse";
import { lintExplainer } from "../src/markup/lint";

const SAMPLE = `
<item anchor="intro" title="DNS basics" text="Names become addresses."></item>
<say lang="en-US" title="DNS" text="[DNS](#intro) answers one question."/>
<item layout="cards" anchor="kinds" title="Kinds">
<item anchor="a" title="A record" text="Name to IPv4."/>
<item anchor="cname" title="CNAME" text="Name to name."/>
</item>
<say lang="en-US" title="Kinds" text="[Records](#kinds) differ: [an A record](#a) maps to IPv4 and [a CNAME](#cname) maps to a name."/>
<item type="code" anchor="code" title="Lookup" language="javascript" filename="dns.js"><![CDATA[
const ip = await lookup("example.com");
console.log(ip);
]]></item>
<say lang="en-US" title="Lookup" text="[The lookup](#code) [awaits the answer](#code:L1 'await lookup') and [prints it](#code:L2 'console.log(ip)')."/>
<followup prompt="How does DNS caching work?"/>
<followup prompt="What is a CDN?"/>
`;

describe("parseMarkup", () => {
  it("reads items, nested entries, CDATA and self-closing says", () => {
    const r = parseMarkup(SAMPLE);
    expect(r.complete).toBe(true);
    expect(r.issues).toEqual([]);
    expect(r.nodes.map((n) => n.kind)).toEqual(["item", "say", "item", "say", "item", "say", "followup", "followup"]);
  });

  it("decodes entities in attributes", () => {
    const r = parseMarkup(`<item anchor="x" title="A &quot;quoted&quot; &lt;tag&gt;"></item>`);
    expect(r.nodes[0].attrs.title).toBe('A "quoted" <tag>');
  });

  it("treats a cut-off stream as incomplete instead of failing", () => {
    const cut = SAMPLE.slice(0, SAMPLE.indexOf("console.log"));
    const r = parseMarkup(cut);
    expect(r.complete).toBe(false);
    expect(r.issues).toEqual([]);
  });

  it("flags a say nested inside an item", () => {
    const r = parseMarkup(`<item anchor="a" title="t"><say lang="en-US" text="hi"/></item>`);
    expect(r.issues[0].message).toMatch(/inside item "a"/);
  });
});

describe("parseExplainer", () => {
  it("builds typed slides with their narration", () => {
    const ex = parseExplainer(SAMPLE);
    expect(ex.title).toBe("DNS basics");
    expect(ex.slides.map((s) => s.type)).toEqual(["intro", "layout", "code"]);
    const code = ex.slides[2];
    expect(code.type === "code" && code.code.split("\n")).toEqual([
      'const ip = await lookup("example.com");',
      "console.log(ip);",
    ]);
    expect(ex.slides[1].says).toHaveLength(1);
    expect(ex.followups).toHaveLength(2);
  });
});

describe("lintExplainer", () => {
  it("passes a well-formed explainer", () => {
    expect(lintExplainer(parseExplainer(SAMPLE))).toEqual([]);
  });

  it("catches a selector that is not on the referenced line", () => {
    const bad = SAMPLE.replace("'await lookup'", "'fetch('");
    const issues = lintExplainer(parseExplainer(bad));
    expect(issues.some((i) => i.level === "error" && /not on line 1/.test(i.message))).toBe(true);
  });

  it("catches unknown anchors, missing narration and unlabelled scene steps", () => {
    const bad = `
<item anchor="intro" title="T" text="x"></item>
<say lang="en-US" title="t" text="[x](#nowhere) y"/>
<item type="scene" anchor="s" title="S"><item anchor="go" title="Go"/><![CDATA[<div data-composition-id="s"></div><script>const tl = gsap.timeline();</script>]]></item>`;
    const messages = lintExplainer(parseExplainer(bad))
      .map((i) => i.message)
      .join("\n");
    expect(messages).toMatch(/unknown anchor "#nowhere"/);
    expect(messages).toMatch(/no narration/);
    expect(messages).toMatch(/no matching tl.addLabel\("go"\)/);
  });
});
