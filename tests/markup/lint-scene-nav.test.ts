import { describe, expect, it } from "vitest";
import { lintExplainer, sceneNavigationIssues } from "../../src/markup/lint";
import { parseExplainer } from "../../src/markup/parse";

const scene = (markup: string, body = "") => `<item type="scene" anchor="s" title="T" text="t">
<item anchor="st1" title="one"/>
<![CDATA[<div data-composition-id="s" data-width="960" data-height="540">${markup}</div>
<script>const tl = gsap.timeline({paused:true}); tl.addLabel("st1"); ${body}
window.__timelines["s"] = tl;</script>]]></item>
<say lang="en-US" title="T" text="[Hi](#s) [one](#st1)"/>
<followup prompt="1"/><followup prompt="2"/>`;
const errors = (xml: string) =>
  lintExplainer(parseExplainer(xml))
    .filter((i) => i.level === "error")
    .map((i) => i.message)
    .join("\n");

describe("scene navigation lint", () => {
  it.each([
    ["location.href='https://x.io'", /window\.location/],
    ["window.location = '/x'", /window\.location/],
    ["top.location.replace('/x')", /window\.location/],
    ["document.location.assign('/x')", /window\.location/],
    ["window['location']", /window\.location/],
    ["window.open('/x')", /window\.open/],
    ["open('/x')", /window\.open/],
    ["window['open']('/x')", /window\.open/],
    ["self['location']='/x'", /window\.location/],
    ['window["location"].href="/x"', /window\.location/],
    ["self.open('/x')", /window\.open/],
    ["parent.location.href='/x'", /window\.location/],
    ["const location = {}; window.location = '/x'", /window\.location/],
    ["function open(){}; window.open('/x')", /window\.open/],
    ["document.createElement('a')", /link/],
    ["document.createElement('iframe')", /link/],
  ])("rejects script %s", (body, re) => {
    expect(errors(scene("<p>x</p>", body))).toMatch(re);
  });

  it.each([
    ['<meta http-equiv="refresh" content="0;url=/x">', /<meta>/],
    ['<form action="/x"></form>', /<form>/],
    ['<iframe src="about:blank"></iframe>', /<iframe>/],
    ['<link rel="stylesheet" href="x">', /<link>/],
    ['<object data="x"></object>', /<object>/],
    ['<embed src="x">', /<embed>/],
    ['<a href="#x">x</a>', /link/],
    ['<img src="//evil.example/a.png">', /protocol-relative/],
    ['<div style="background:url(//evil.example/a.png)"></div>', /protocol-relative/],
    ['<svg><use href="//evil.example/a.svg#x"/></svg>', /protocol-relative/],
    ["<div onclick=\"location.href='/x'\">x</div>", /window\.location/],
    ["<div onclick=\"open('/x')\">x</div>", /window\.open/],
    ['<p data-x="javascript:alert(1)">x</p>', /javascript:/],
    ['<p data-x="&#106;avascript:alert(1)">x</p>', /javascript:/],
    ['<p data-x="&#x6a;avascript&colon;alert(1)">x</p>', /javascript:/],
    ['<p data-x="java&#9;script:alert(1)">x</p>', /javascript:/],
    ['<p data-x="java\tscript:alert(1)">x</p>', /javascript:/],
    ['<map name="m"><area href="/x"></map>', /<(map|area)>/],
    ['<svg><a xlink:href="/x"><text>x</text></a></svg>', /link/],
  ])("rejects markup %s", (markup, re) => {
    expect(errors(scene(markup))).toMatch(re);
  });

  it.each([
    "let location = {x:1}; location.x = 2;",
    "const location = 'a'; tl.to('p',{x:location.length});",
    "var location = 1; location = 2;",
    "function open(a){return a;} open(3);",
    "const open = (n) => n; open(1);",
    "function f(open){ return open(1); }",
  ])("accepts local binding %s", (body) => {
    expect(errors(scene("<p>x</p>", body))).toBe("");
  });

  it("accepts a clean scene and ordinary words like location or open in prose", () => {
    const prose = "<p>The location of the open door, a href mention and 1/2 are fine.</p>";
    expect(errors(scene(prose, "tl.to('p',{x:10});"))).toBe("");
    expect(sceneNavigationIssues("<div>plain</div>")).toEqual([]);
  });
});
