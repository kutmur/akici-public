import { JSDOM } from "jsdom";
import { beforeAll, describe, expect, it } from "vitest";
import { bundleToolkit } from "../../scripts/vite-akici-toolkit";
import { COLOUR_TOKEN_NAMES } from "../../src/core/theme-tokens";
import { ICON_NAMES } from "../../src/player/toolkit/icon-names.generated";

interface Handle {
  g: Element;
  [key: string]: unknown;
}

interface Akici {
  rough: Record<string, (...args: unknown[]) => Element>;
  draw(target: unknown): Element[] & { fills: Element[] };
  icon(name: string, opts?: Record<string, unknown>): Element;
  chart: Record<string, (data: unknown, opts?: Record<string, unknown>) => Handle>;
  icons: readonly string[];
  tokens: readonly string[];
}

interface Sandbox {
  akici: Akici;
  gsapCalls: Array<{ targets: unknown; vars: Record<string, unknown> }>;
  window: Window & typeof globalThis;
}

const TOOLKIT_BUDGET_CHARS = 164_000;

let bundle = "";

beforeAll(async () => {
  bundle = (await bundleToolkit()).code;
});

function sandbox(): Sandbox {
  const dom = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only" });
  const win = dom.window as unknown as Window & typeof globalThis & Record<string, unknown>;
  const gsapCalls: Sandbox["gsapCalls"] = [];
  win.gsap = { set: (targets: unknown, vars: Record<string, unknown>) => gsapCalls.push({ targets, vars }) };
  (win.SVGElement.prototype as unknown as Record<string, unknown>).getTotalLength = () => 120;
  win.Math.random = () => {
    throw new Error("Math.random is not allowed in the toolkit");
  };
  win.eval(bundle);
  return { akici: (win as unknown as { akici: Akici }).akici, gsapCalls, window: win };
}

describe("toolkit bundle", () => {
  it("installs a frozen akici global with the documented surface", () => {
    const { akici, window } = sandbox();
    expect(Object.keys(akici).sort()).toEqual(["chart", "draw", "icon", "icons", "rough", "tokens"]);
    expect(Object.keys(akici.rough).sort()).toEqual(["arrow", "circle", "ellipse", "line", "path", "rect"]);
    expect(Object.keys(akici.chart).sort()).toEqual(["area", "bar", "line", "pie"]);
    expect(Object.isFrozen(akici)).toBe(true);
    expect(() => {
      "use strict";
      (window as unknown as { akici: unknown }).akici = null;
    }).toThrow();
    expect(akici.tokens).toEqual(COLOUR_TOKEN_NAMES);
    expect(akici.icons).toEqual(ICON_NAMES);
  });

  it("deep-freezes the exposed icon and token lists", () => {
    const { akici, window } = sandbox();
    expect(Object.isFrozen(akici.icons)).toBe(true);
    expect(Object.isFrozen(akici.tokens)).toBe(true);
    expect(Object.isFrozen(akici.rough)).toBe(true);
    expect(() => {
      "use strict";
      (akici.icons as unknown as string[]).push("x");
    }).toThrow();
    expect(() => {
      "use strict";
      (akici.tokens as unknown as string[])[0] = "x";
    }).toThrow();
    expect(Object.isFrozen(window)).toBe(false);
  });

  it("carries a licence banner naming the bundled libraries", () => {
    const head = bundle.slice(0, bundle.indexOf("*/") + 2);
    for (const word of [
      "roughjs (MIT)",
      "d3-scale",
      "d3-shape",
      "d3-array",
      "d3-color",
      "d3-format",
      "d3-interpolate",
      "d3-path",
      "d3-time",
      "d3-time-format",
      "ISC",
      "Lucide",
      "Feather icons (MIT)",
      "THIRD_PARTY_NOTICES.md",
    ])
      expect(head).toContain(word);
  });

  it("stays within the bundle size budget", () => {
    expect(bundle.length).toBeLessThan(TOOLKIT_BUDGET_CHARS);
  });

  it("contains no timers or animation frames of its own", () => {
    expect(bundle).not.toMatch(/requestAnimationFrame|setTimeout|setInterval/);
  });
});

describe("akici.rough", () => {
  it("is deterministic: identical calls produce identical SVG", () => {
    const a = sandbox().akici.rough.rect(10, 20, 200, 80, { stroke: "sa", fill: "sb" });
    const b = sandbox().akici.rough.rect(10, 20, 200, 80, { stroke: "sa", fill: "sb" });
    expect(a.outerHTML).toBe(b.outerHTML);
    const { akici } = sandbox();
    expect(akici.rough.rect(10, 20, 200, 80).outerHTML).toBe(akici.rough.rect(10, 20, 200, 80).outerHTML);
  });

  it("never falls back to Math.random, whatever the seed", () => {
    const { akici } = sandbox();
    for (const seed of [0, -1, -2, 1, 7, 2 ** 31, 1e12]) {
      const a = akici.rough.rect(0, 0, 40, 30, { seed, fill: "sa" }).outerHTML;
      const b = akici.rough.rect(0, 0, 40, 30, { seed, fill: "sa" }).outerHTML;
      expect(a, String(seed)).toBe(b);
    }
    expect(() => akici.rough.arrow(0, 0, 50, 50, { seed: 0 })).not.toThrow();
    expect(() => akici.rough.arrow(0, 0, 50, 50, { seed: -2 })).not.toThrow();
  });

  it("changes with the seed and uses theme tokens for colour", () => {
    const { akici } = sandbox();
    const base = akici.rough.circle(50, 50, 30, { stroke: "var(--sa)" });
    expect(base.outerHTML).toContain('stroke="var(--sa)"');
    expect(akici.rough.circle(50, 50, 30, { stroke: "var(--sa)", seed: 99 }).outerHTML).not.toBe(base.outerHTML);
    const filled = akici.rough.rect(0, 0, 100, 60, { fill: "sc", fillStyle: "solid" });
    expect(filled.outerHTML).toContain("var(--sc)");
    expect(filled.outerHTML).not.toMatch(/#[0-9a-f]{3,6}\b/i);
  });

  it("builds g nodes for every shape", () => {
    const { akici } = sandbox();
    const shapes = [
      akici.rough.rect(0, 0, 10, 10),
      akici.rough.line(0, 0, 10, 10),
      akici.rough.circle(5, 5, 5),
      akici.rough.ellipse(5, 5, 8, 4),
      akici.rough.path("M0 0 L10 10 L20 0"),
    ];
    for (const s of shapes) {
      expect(s.tagName).toBe("g");
      expect(s.querySelectorAll("path").length).toBeGreaterThan(0);
      expect(s.getAttribute("data-akici")).toBe("rough");
    }
    const arrow = akici.rough.arrow(0, 0, 100, 0);
    expect(arrow.children).toHaveLength(3);
  });

  it("rejects hardcoded colours and bad numbers with a clear error", () => {
    const { akici } = sandbox();
    expect(() => akici.rough.rect(0, 0, 10, 10, { stroke: "#f00" })).toThrow(/not a theme token/);
    expect(() => akici.rough.rect(0, 0, 10, 10, { fill: "red" })).toThrow(/not a theme token/);
    expect(() => akici.rough.rect(0, 0, 10, 10, { stroke: "rgb(0,0,0)" })).toThrow(/theme token/);
    expect(() => akici.rough.rect(NaN, 0, 10, 10)).toThrow(/finite number/);
    expect(() => akici.rough.path("")).toThrow(/non-empty/);
  });
});

describe("akici.draw", () => {
  it("prepares stroke-dash on stroked paths and hides fill-only paths", () => {
    const { akici, gsapCalls } = sandbox();
    const g = akici.rough.rect(0, 0, 100, 60, { fill: "sa", fillStyle: "solid" });
    const strokes = akici.draw(g);
    expect(strokes.length).toBeGreaterThan(0);
    const dash = gsapCalls.find((c) => "strokeDasharray" in c.vars);
    expect(dash?.vars).toEqual({ strokeDasharray: "120 122", strokeDashoffset: 121 });
    expect(strokes.fills.length).toBeGreaterThan(0);
    expect(gsapCalls.some((c) => c.vars.opacity === 0)).toBe(true);
  });

  it("rejects non-elements", () => {
    expect(() => sandbox().akici.draw(null)).toThrow(/SVG element/);
  });
});

describe("akici.icon", () => {
  it("renders a Lucide icon as an svg that follows the theme", () => {
    const { akici } = sandbox();
    const svg = akici.icon("atom", { size: 64, color: "accent" });
    expect(svg.tagName).toBe("svg");
    expect(svg.getAttribute("viewBox")).toBe("0 0 24 24");
    expect(svg.getAttribute("width")).toBe("64");
    expect(svg.getAttribute("stroke")).toBe("var(--accent)");
    expect(svg.querySelectorAll("path,circle,ellipse,line,rect,polyline,polygon").length).toBeGreaterThan(0);
  });

  it("is deterministic and builds every allowlisted icon", () => {
    const { akici } = sandbox();
    expect(akici.icon("heart").outerHTML).toBe(akici.icon("heart").outerHTML);
    for (const name of ICON_NAMES) expect(akici.icon(name).children.length, name).toBeGreaterThan(0);
  });

  it("rejects names that exist only on the prototype chain", () => {
    const { akici } = sandbox();
    for (const name of ["constructor", "__proto__", "toString", "hasOwnProperty", "valueOf"])
      expect(() => akici.icon(name), name).toThrow(/unknown icon/);
  });

  it("throws a clear error for unknown names and bad colours", () => {
    const { akici } = sandbox();
    expect(() => akici.icon("not-an-icon")).toThrow(/unknown icon "not-an-icon"/);
    expect(() => akici.icon("atom", { color: "#fff" })).toThrow(/theme token/);
    expect(() => akici.icon("atom", { size: -1 })).toThrow(/size/);
  });

  it("ships a curated allowlist of at least 150 education-friendly icons", () => {
    expect(ICON_NAMES.length).toBeGreaterThanOrEqual(150);
    for (const name of ["atom", "dna", "calculator", "coins", "cpu", "leaf", "heart-pulse", "landmark", "users"])
      expect(ICON_NAMES).toContain(name);
  });
});

describe("akici.chart", () => {
  const data = [
    { label: "Mon", value: 4 },
    { label: "Tue", value: 8 },
    { label: "Wed", value: 6 },
  ];

  it("bar builds one rect per datum with heights proportional to value", () => {
    const { akici } = sandbox();
    const c = akici.chart.bar(data, { x: 10, y: 20, width: 400, height: 300 });
    const bars = c.bars as Element[];
    expect(bars).toHaveLength(3);
    const h = bars.map((b) => Number(b.getAttribute("height")));
    expect(h[1] / h[0]).toBeCloseTo(2, 1);
    expect(h[2] / h[0]).toBeCloseTo(1.5, 1);
    expect(c.g.getAttribute("transform")).toBe("translate(10,20)");
    expect((bars[0] as unknown as SVGElement).style.transformOrigin).toBe("50% 100%");
    expect((c.labels as Element[]).map((l) => l.textContent)).toEqual(["Mon", "Tue", "Wed"]);
    expect((c.values as Element[]).map((l) => l.textContent)).toEqual(["4", "8", "6"]);
    expect(bars[0].getAttribute("fill")).toBe("var(--sa)");
    expect(bars[1].getAttribute("fill")).toBe("var(--sb)");
  });

  it("uses only theme tokens for every colour it emits", () => {
    const { akici } = sandbox();
    const html = [
      akici.chart.bar(data).g.outerHTML,
      akici.chart.line(data, { smooth: true }).g.outerHTML,
      akici.chart.area(data).g.outerHTML,
      akici.chart.pie(data).g.outerHTML,
    ].join("");
    expect(html).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(|hsl\(/i);
    expect(html).toContain("var(--ink)");
    expect(html).toContain("var(--ink-soft)");
  });

  it("is deterministic for every chart type", () => {
    const a = sandbox().akici.chart;
    const b = sandbox().akici.chart;
    for (const kind of ["bar", "line", "area", "pie"] as const) {
      expect(a[kind](data, { color: "sd" }).g.outerHTML).toBe(b[kind](data, { color: "sd" }).g.outerHTML);
    }
  });

  it("line and area expose a path, dots and an axis for GSAP", () => {
    const { akici } = sandbox();
    const line = akici.chart.line([3, 5, 2, 7], { color: "sc" });
    expect((line.path as Element).getAttribute("d")).toMatch(/^M/);
    expect(line.dots as Element[]).toHaveLength(4);
    expect(line.area).toBeNull();
    expect((line.path as Element).getAttribute("stroke")).toBe("var(--sc)");
    const area = akici.chart.area([3, 5, 2, 7]);
    expect((area.area as Element).getAttribute("d")).toMatch(/Z$/);
    expect(area.g.querySelectorAll("path")).toHaveLength(2);
  });

  it("pie builds slices that add up and puts text on slices in on-colours", () => {
    const { akici } = sandbox();
    const c = akici.chart.pie(
      [
        { label: "A", value: 50 },
        { label: "B", value: 30 },
        { label: "C", value: 20, color: "accent" },
      ],
      { innerRadius: 40 },
    );
    expect(c.slices as Element[]).toHaveLength(3);
    expect((c.values as Element[]).map((v) => v.textContent)).toEqual(["50%", "30%", "20%"]);
    expect((c.values as Element[]).map((v) => v.getAttribute("fill"))).toEqual([
      "var(--on-sa)",
      "var(--on-sb)",
      "var(--accent-ink)",
    ]);
    expect((c.labels as Element[]).map((l) => l.textContent)).toEqual(["A", "B", "C"]);
  });

  it("tolerates a non-array opts.colors by using the theme fills", () => {
    const { akici } = sandbox();
    for (const colors of ["sa", 5, {}, null]) {
      const h = akici.chart.bar([1, 2, 3], { colors } as never);
      expect(h.g.querySelectorAll("rect[data-index]").length).toBe(3);
    }
  });

  it("handles negative values and rejects NaN or Infinity", () => {
    const { akici } = sandbox();
    const h = akici.chart.bar([{ value: -4 }, { value: 6 }, { value: 0 }]);
    const rects = [...h.g.querySelectorAll("rect[data-index]")];
    expect(rects).toHaveLength(3);
    for (const r of rects) expect(Number(r.getAttribute("height"))).toBeGreaterThanOrEqual(0);
    expect(() => akici.chart.line([1, NaN])).toThrow(/numeric value/);
    expect(() => akici.chart.area([1, Infinity])).toThrow(/numeric value/);
    expect(() => akici.chart.line([-3, -1, -2]).g.outerHTML).not.toThrow();
  });

  it("draws a single-point line and area without NaN", () => {
    const { akici } = sandbox();
    for (const kind of ["line", "area"] as const) {
      const h = akici.chart[kind]([5]);
      expect(h.g.outerHTML, kind).not.toMatch(/NaN|undefined/);
      expect(h.g.querySelectorAll("circle").length).toBe(1);
    }
  });

  it("rejects bad input with a clear error", () => {
    const { akici } = sandbox();
    expect(() => akici.chart.bar([])).toThrow(/non-empty array/);
    expect(() => akici.chart.bar([{ label: "x", value: NaN }])).toThrow(/numeric value/);
    expect(() => akici.chart.bar(data, { color: "#00f" })).toThrow(/theme token/);
    expect(() => akici.chart.pie([{ label: "x", value: -1 }])).toThrow(/negative/);
    expect(() => akici.chart.pie([{ label: "x", value: 0 }])).toThrow(/more than zero/);
    expect(() => akici.chart.line(data, { width: 10 })).toThrow(/above 40/);
  });
});
