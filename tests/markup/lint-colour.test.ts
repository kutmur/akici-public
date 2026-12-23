import { describe, expect, it } from "vitest";
import { sceneColourFindings } from "../../src/markup/colour-lint";
import { lintExplainer, PIPELINE_LINT, sceneIconIssues } from "../../src/markup/lint";
import { parseExplainer } from "../../src/markup/parse";

const scene = (markup: string, body = "") => `<item type="scene" anchor="s" title="T" text="t">
<item anchor="st1" title="one"/>
<![CDATA[<div data-composition-id="s" data-width="960" data-height="540">${markup}</div>
<script>const tl = gsap.timeline({paused:true}); tl.addLabel("st1"); ${body}
window.__timelines["s"] = tl;</script>]]></item>
<say lang="en-US" title="T" text="[Hi](#s) [one](#st1)"/>
<followup prompt="1"/><followup prompt="2"/>`;

const colourErrors = (xml: string) =>
  lintExplainer(parseExplainer(xml))
    .filter((i) => i.level === "error" && /hardcodes colours/.test(i.message))
    .map((i) => i.message);

describe("colour lint: rejects hardcoded colours", () => {
  it.each([
    ['<div style="background:#fff">x</div>', ""],
    ['<div style="BACKGROUND : #FFF">x</div>', ""],
    ['<div style="color: RGB( 255 , 0 , 0 )">x</div>', ""],
    ['<div style="color:rgba(0,0,0,.4)">x</div>', ""],
    ['<div style="color:hsl(10 50% 50%)">x</div>', ""],
    ['<div style="color:hsla(10,50%,50%,.3)">x</div>', ""],
    ['<div style="border:2px solid Red">x</div>', ""],
    ['<div style="background:linear-gradient(to right, var(--sa), #000)">x</div>', ""],
    ['<div style="box-shadow:0 0 4px var(--sa, #123456)">x</div>', ""],
    ['<div style="--c:#ff0000">x</div>', ""],
    ['<div style="color:white">x</div>', ""],
    ["<div>x</div><style>.a { color: #abc; }</style>", ""],
    ["<div>x</div><style>@media (min-width:1px){ .a { background: tomato } }</style>", ""],
    ['<svg><rect fill="#f00" width="1" height="1"/></svg>', ""],
    ['<svg><rect fill="RED" width="1" height="1"/></svg>', ""],
    ["<svg><circle stroke='rgb(1,2,3)' r='3'/></svg>", ""],
    ['<svg><stop stop-color="#fff"/></svg>', ""],
    ['<svg><rect fill = "  #FFF " width="1"/></svg>', ""],
    ["<p>x</p>", 'document.querySelector("rect").setAttribute("fill", "#fff");'],
    ["<p>x</p>", "el.setAttribute('stroke', 'Blue');"],
    ["<p>x</p>", 'el.setAttribute("style", "color:#f00; top:1px");'],
    ["<p>x</p>", 'el.style.color = "#FFF";'],
    ["<p>x</p>", 'el.style.backgroundColor = "red";'],
    ["<p>x</p>", 'el.style["background-color"] = "rgb(0,0,0)";'],
    ["<p>x</p>", 'el.style.cssText = "background:#000";'],
    ["<p>x</p>", 'el.style.setProperty("color", "#fff");'],
    ["<p>x</p>", 'gsap.to(el, { fill: "#f00", duration: 1 });'],
    ["<p>x</p>", 'tl.to(el, { backgroundColor: "#00f" }, 0);'],
    ["<p>x</p>", 'tl.to(el, { "background-color": "blue" }, 0);'],
    ["<p>x</p>", 'tl.to(el, { attr: { stroke: "#123" } }, 0);'],
    ["<p>x</p>", 'tl.set(el, { css: { borderColor: "RED" } });'],
    ["<p>x</p>", 'const palette = ["#e63946", "#457b9d"];'],
    ["<p>x</p>", "const c = `rgb(${r}, 0, 0)`;"],
    ["<p>x</p>", 'const c = "hsl(200 50% 50%)";'],
    ["<p>x</p>", 'svg.innerHTML = \'<rect fill="#f00" width="5" height="5"/>\';'],
    ["<p>x</p>", "box.innerHTML = '<i style=\"color:#abcdef\">x</i>';"],
    ["<p>x</p>", 'const css = "color:#fff;font-size:12px";'],
  ])("%s | %s", (markup, body) => {
    const found = colourErrors(scene(markup, body));
    expect(found, `${markup} ${body}`).toHaveLength(1);
    expect(found[0]).toMatch(/var\(--/);
  });

  it("names the literal and gives a repair hint", () => {
    const [message] = colourErrors(scene('<div style="color:#ff00aa">x</div>'));
    expect(message).toContain("#ff00aa");
    expect(message).toContain("style attribute");
    expect(message).toContain("var(--sa)..var(--sf)");
    expect(message).toContain("var(--on-sa)");
  });

  it("reports one aggregated error and counts the rest", () => {
    const [message] = colourErrors(
      scene(
        '<div style="color:#111;background:#222;border:1px solid #333;outline:1px solid #444;box-shadow:0 0 1px #555">x</div>',
      ),
    );
    expect(message).toMatch(/\+\d+ more/);
  });
});

describe("colour lint: allows theme tokens and plain text", () => {
  it.each([
    ['<div style="background:var(--panel);color:var(--ink)">x</div>', ""],
    ['<div style="border:2px solid var(--sa);box-shadow:0 0 6px var(--rule)">x</div>', ""],
    ['<div style="color:currentColor;background:transparent">x</div>', ""],
    ['<div style="background:color-mix(in srgb, var(--sa) 20%, transparent)">x</div>', ""],
    ['<div style="--c:var(--sd)">x</div>', ""],
    [
      '<svg><rect fill="var(--sa)" stroke="var(--ink)" width="1" height="1"/><path fill="none" stroke="currentColor"/></svg>',
      "",
    ],
    ['<svg><rect fill="url(#grad)" width="1" height="1"/></svg>', ""],
    ["<p>The red team and the Blue team wore white and black.</p>", ""],
    ["<p>Use #fff or rgb(1,2,3) in CSS</p>", ""],
    ["<p style=\"font-family:Tomato, sans-serif;content:'red'\">x</p>", ""],
    ["<style>#add .tan { color: var(--ink); } a:hover { top: 1px }</style><p>x</p>", ""],
    ["<p>x</p>", 'el.setAttribute("fill", "var(--sa)");'],
    ["<p>x</p>", 'el.style.color = "var(--ink)";'],
    ["<p>x</p>", 'gsap.to(el, { fill: "var(--sb)", backgroundColor: "var(--panel)" });'],
    ["<p>x</p>", 'const label = "Red"; const msg = "Color: red";'],
    ["<p>x</p>", 'tl.to("#bad", { opacity: 1 }); const a = $("#add"); document.querySelector("#fab");'],
    ["<p>x</p>", 'tl.fromTo("#cafe", { x: 0 }, { x: 5 });'],
    ["<p>x</p>", 'const s = "#hello";'],
    ["<p>x</p>", "// el.style.color = '#fff' in a comment\n/* fill: red */"],
  ])("%s | %s", (markup, body) => {
    expect(colourErrors(scene(markup, body))).toEqual([]);
  });

  it("ignores narration and titles", () => {
    const xml = `<item anchor="intro" title="Red and #fff" text="rgb(0,0,0) is black"></item>
<say lang="en-US" title="T" text="[Red](#intro) means stop, white means go, #fff"/>
<followup prompt="1"/><followup prompt="2"/>`;
    expect(colourErrors(xml)).toEqual([]);
  });

  it("finds nothing in a token-only scene", () => {
    expect(sceneColourFindings(scene('<div style="color:var(--ink)">x</div>'))).toEqual([]);
  });
});

describe("icon allowlist lint", () => {
  it("rejects an unknown literal icon name with suggestions", () => {
    const issues = sceneIconIssues(scene("<p>x</p>", 'document.body.append(akici.icon("heart-beat"));'));
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain('unknown icon "heart-beat"');
    expect(issues[0]).toContain("heart");
  });

  it("is a lint error through lintExplainer", () => {
    const xml = scene("<p>x</p>", "akici.icon('nope-icon', {size: 30});");
    const errors = lintExplainer(parseExplainer(xml)).filter(
      (i) => i.level === "error" && /unknown icon/.test(i.message),
    );
    expect(errors).toHaveLength(1);
  });

  it("accepts allowlisted names, spaced calls and dynamic names", () => {
    const body = 'akici.icon("atom"); akici . icon( `dna` , {size: 20}); akici.icon(name); akici.icon("x" + y);';
    expect(sceneIconIssues(scene("<p>x</p>", body))).toEqual([]);
  });
});

describe("colour lint: generic string branch and selector arrays", () => {
  const found = (body: string) => sceneColourFindings(scene("<p>x</p>", body));

  it.each(['"Lab (day 2)"', '"Color (RGB)"', '"Lab(day 2)"', '"hsl design"', '"RGB (red, green, blue)"'])(
    "does not flag prose such as %s",
    (lit) => {
      expect(found(`el.textContent = ${lit}; const label = ${lit};`)).toEqual([]);
    },
  );

  it.each(['"rgb(1,2,3)"', '"rgba(0,0,0,.5)"', '"lab(50% 20 30)"', '"hsl(10deg 50% 50%)"', '"color(srgb 1 0 0)"'])(
    "still flags the real colour function %s",
    (lit) => {
      expect(found(`const x = ${lit};`).length).toBeGreaterThan(0);
    },
  );

  it.each([
    'gsap.to(["#bad", "#add"], {opacity: 1});',
    'tl.from(["#bad","#add","#dad"], {opacity: 0});',
    'tl.fromTo(["#bad", "#add"], {opacity: 0}, {opacity: 1});',
    'gsap.set(["#bad", "#add"], {x: 0});',
    'gsap.utils.toArray(["#bad", "#add"]);',
    'document.querySelectorAll("#bad"); document.querySelector("#add");',
    'gsap.getProperty("#bad", "x");',
  ])("treats hex-word ids as selectors in %s", (body) => {
    expect(found(body)).toEqual([]);
  });

  it("still flags an exact hex string outside a selector call", () => {
    expect(found('const c = ["#bad", "#add"];').length).toBeGreaterThan(0);
    expect(found('el.append("#bad");').length).toBeGreaterThan(0);
  });
});

describe("icon lint: template literals and suggestions", () => {
  it("ignores interpolated template names", () => {
    expect(sceneIconIssues(scene("<p>x</p>", "akici.icon(`atom-${n}`); akici.icon(`${n}`);"))).toEqual([]);
  });

  it("checks a static template literal and suggests close names", () => {
    const issues = sceneIconIssues(scene("<p>x</p>", "akici.icon(`heart-beat`);"));
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatch(/similar icons: .*heart/);
  });

  it("lists nothing specific when no name is close", () => {
    const issues = sceneIconIssues(scene("<p>x</p>", 'akici.icon("zzzz");'));
    expect(issues[0]).toContain("pick a name from the curated icon list");
  });

  it("reports each unknown name once", () => {
    expect(sceneIconIssues(scene("<p>x</p>", 'akici.icon("nopee"); akici.icon("nopee");'))).toHaveLength(1);
  });
});

describe("lint severity options", () => {
  const xml = scene('<div style="color:#ff00aa">x</div>', 'akici.icon("nope-icon");');
  const levels = (issues: ReturnType<typeof lintExplainer>, re: RegExp) =>
    issues.filter((i) => re.test(i.message)).map((i) => i.level);

  it("reports literal colours as an error by default", () => {
    const issues = lintExplainer(parseExplainer(xml));
    expect(levels(issues, /hardcodes colours/)).toEqual(["error"]);
    expect(levels(issues, /unknown icon/)).toEqual(["error"]);
  });

  it("downgrades only literal colours to a warning for the pipeline", () => {
    const issues = lintExplainer(parseExplainer(xml), PIPELINE_LINT);
    expect(levels(issues, /hardcodes colours/)).toEqual(["warning"]);
    expect(levels(issues, /unknown icon/)).toEqual(["error"]);
  });
});

describe("icon lint: model-supplied names in messages", () => {
  it("caps the echoed name to 40 characters", () => {
    const long = `a${"b".repeat(80)}`;
    const [message] = sceneIconIssues(scene("<p>x</p>", `akici.icon("${long}");`));
    expect(message).toContain(`unknown icon "${long.slice(0, 40)}"`);
    expect(message).not.toContain(long.slice(0, 41));
  });

  it("strips characters outside word characters and hyphens", () => {
    const [message] = sceneIconIssues(scene("<p>x</p>", 'akici.icon("bad name;<b>\\n</b>-x");'));
    expect(message).toMatch(/unknown icon "badnamebnb-x"/);
  });

  it("labels a name with nothing left after sanitising and suggests nothing", () => {
    const issues = sceneIconIssues(scene("<p>x</p>", 'akici.icon(""); akici.icon("<>");'));
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain('unknown icon "(invalid name)"');
    expect(issues[0]).toContain("pick a name from the curated icon list");
  });

  it("dedupes on the sanitised name", () => {
    const issues = sceneIconIssues(
      scene("<p>x</p>", 'akici.icon("nope-x"); akici.icon("nope-x!"); akici.icon("nope-x ");'),
    );
    expect(issues).toEqual([expect.stringContaining('unknown icon "nope-x"')]);
  });
});
