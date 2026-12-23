import { describe, expect, it } from "vitest";
import {
  CURATED_THEMES,
  DEFAULT_THEME_ID,
  FILL_NAMES,
  THEMES,
  THEME_IDS,
  THEME_TOKEN_NAMES,
  findTheme,
  resolveTheme,
  themeCssText,
  type Theme,
} from "../../src/core/themes";

function channel(v: number): number {
  const s = v / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const t = (th: Theme, name: (typeof THEME_TOKEN_NAMES)[number]) => th.tokens[name];

describe("themes", () => {
  it("ships eight curated themes plus the classic default", () => {
    expect(CURATED_THEMES.map((x) => x.id)).toEqual([
      "paper",
      "pastel",
      "cream",
      "contrast-light",
      "ocean",
      "midnight",
      "forest",
      "vivid",
    ]);
    expect(THEME_IDS[0]).toBe(DEFAULT_THEME_ID);
    expect(new Set(THEME_IDS).size).toBe(THEME_IDS.length);
  });

  it("defines every token as a hex colour or a font stack", () => {
    for (const th of THEMES)
      for (const n of THEME_TOKEN_NAMES) {
        const v = t(th, n);
        if (["display", "body", "mono"].includes(n)) expect(v.length).toBeGreaterThan(3);
        else expect(v, `${th.id} ${n}`).toMatch(/^#[0-9a-f]{6}$/);
      }
  });

  it("keeps ink readable on the highlight background in every theme", () => {
    for (const th of THEMES) expect(contrast(t(th, "ink"), t(th, "hl")), th.id).toBeGreaterThanOrEqual(4.5);
  });

  it("uses only bundled fonts or system stacks", () => {
    const allowed = /Schibsted Grotesk Variable|Instrument Serif|Martian Mono|system-ui|ui-monospace|Georgia/;
    for (const th of THEMES) for (const n of ["display", "body", "mono"] as const) expect(t(th, n)).toMatch(allowed);
  });

  it.each(THEMES.map((x) => [x.id, x] as const))("%s: text colours meet 4.5:1", (_id, th) => {
    for (const bg of ["stage", "panel"] as const) {
      expect(contrast(t(th, "ink"), t(th, bg)), `ink on ${bg}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(t(th, "ink-soft"), t(th, bg)), `ink-soft on ${bg}`).toBeGreaterThanOrEqual(4.5);
    }
    for (const f of FILL_NAMES)
      expect(contrast(t(th, `on-${f}` as "on-sa"), t(th, f)), `on-${f} on ${f}`).toBeGreaterThanOrEqual(4.5);
    expect(contrast(t(th, "accent-ink"), t(th, "accent"))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(THEMES.map((x) => [x.id, x] as const))("%s: code and line-number text meets 4.5:1", (_id, th) => {
    const hex = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
    const activeLine = hex(t(th, "cue")).map((v, i) => v * 0.08 + hex(t(th, "panel"))[i] * 0.92);
    const lum = (c: number[]) => {
      const f = (v: number) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
      return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
    };
    const ratio = (a: number[], b: number[]) => {
      const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
      return (hi + 0.05) / (lo + 0.05);
    };
    for (const n of ["ink", "ink-soft", "sa", "sb", "sc", "sd"] as const) {
      expect(contrast(t(th, n), t(th, "panel")), `${n} on panel`).toBeGreaterThanOrEqual(4.5);
      expect(ratio(hex(t(th, n)), activeLine), `${n} on active code line`).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrast(t(th, "ink-soft"), t(th, "stage"))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(THEMES.map((x) => [x.id, x] as const))("%s: graphic colours meet 3:1", (_id, th) => {
    for (const bg of ["stage", "panel"] as const)
      for (const n of [...FILL_NAMES, "accent", "cue", "line"] as const)
        expect(contrast(t(th, n), t(th, bg)), `${n} on ${bg}`).toBeGreaterThanOrEqual(3);
  });

  it.each(CURATED_THEMES.map((x) => [x.id, x] as const))("%s: accent text meets 4.5:1", (_id, th) => {
    for (const bg of ["stage", "panel"] as const)
      expect(contrast(t(th, "accent"), t(th, bg))).toBeGreaterThanOrEqual(4.5);
  });

  it("classic keeps the original dark look exactly", () => {
    const c = resolveTheme(undefined);
    expect(c.id).toBe("classic");
    expect(c.scheme).toBe("dark");
    expect(c.tokens).toMatchObject({
      stage: "#131a19",
      panel: "#172020",
      ink: "#e5ebe9",
      muted: "#9baba6",
      rule: "#2a3533",
      line: "#5e6d69",
      accent: "#4cc0b4",
      "accent-ink": "#0f1413",
      hl: "#5a4410",
      sa: "#7d9dff",
      sb: "#b393ff",
      sc: "#5fd08e",
      sd: "#ff8b6f",
      cue: "#f2b640",
    });
  });

  it("resolves ids case-insensitively and falls back for unknown ids", () => {
    expect(findTheme("Paper")?.id).toBe("paper");
    expect(findTheme("nope")).toBeUndefined();
    expect(resolveTheme("nope").id).toBe(DEFAULT_THEME_ID);
    expect(resolveTheme(null).id).toBe(DEFAULT_THEME_ID);
  });

  it("renders css text with every token and the colour scheme", () => {
    const css = themeCssText(resolveTheme("paper"));
    for (const n of THEME_TOKEN_NAMES) expect(css).toContain(`--${n}:`);
    expect(css).toContain("color-scheme:light;");
  });
});

describe("scene font stacks", () => {
  it("drops bundled web fonts so scenes only name fonts that can load", async () => {
    const { sceneFontStack } = await import("../../src/core/theme-tokens");
    for (const th of THEMES)
      for (const n of ["display", "body", "mono"] as const) {
        const stack = sceneFontStack(t(th, n));
        expect(stack, `${th.id} ${n}`).not.toMatch(/Schibsted|Instrument Serif|Martian/);
        expect(stack.length).toBeGreaterThan(3);
      }
    expect(sceneFontStack(t(resolveTheme("midnight"), "mono"))).toMatch(/^ui-monospace/);
  });
});
