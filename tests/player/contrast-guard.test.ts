import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CONTRAST_GUARD } from "../../src/player/scene-runtime";

type Style = Record<string, string>;

interface Env {
  doc: Document;
  run(): number;
  soon(): void;
  seek(t: number): void;
  marks(times: number[]): void;
  el(id: string): HTMLElement;
}

const TOKENS: Style = {
  "--stage": "#fbfaf7",
  "--ink": "#1c1b19",
  "--accent-ink": "#ffffff",
  "--panel": "#ffffff",
  "--on-sa": "#ffffff",
  "--on-sb": "#ffffff",
  "--on-sc": "#ffffff",
  "--on-sd": "#ffffff",
  "--on-se": "#ffffff",
  "--on-sf": "#ffffff",
};

function canvas(
  data: number[],
  accepts: (v: string) => boolean,
  hooks: { onSet?: (v: string) => void; onFill?: (v: string) => void } = {},
): object {
  let style = "#000000";
  return {
    clearRect() {},
    fillRect() {
      hooks.onFill?.(style);
    },
    getImageData: () => ({ data }),
    get fillStyle(): string {
      return style;
    },
    set fillStyle(v: string) {
      hooks.onSet?.(v);
      if (accepts(v)) style = v;
    },
  };
}

function setup(
  body: string,
  styles: Record<string, Style>,
  extra: Record<string, unknown> = {},
  tokens: Style = TOKENS,
  onRead?: (el: Element) => void,
): Env {
  const dom = new JSDOM(`<!doctype html><html><body><div data-composition-id="s">${body}</div></body></html>`, {
    runScripts: "outside-only",
  });
  const win = dom.window as unknown as Window & typeof globalThis & Record<string, unknown>;
  const defaults: Style = {
    display: "block",
    visibility: "visible",
    opacity: "1",
    fontSize: "20px",
    fontWeight: "400",
    backgroundColor: "rgba(0, 0, 0, 0)",
    backgroundImage: "none",
    fill: "rgb(0, 0, 0)",
    fillOpacity: "1",
    color: "rgb(0, 0, 0)",
  };
  win.getComputedStyle = ((el: Element) => {
    onRead?.(el);
    const probe = (el as HTMLElement).getAttribute?.("data-probe");
    if (probe) return { color: tokens[`--${probe}`] ?? "rgba(0, 0, 0, 0)", getPropertyValue: () => "" };
    const own = styles[el.id] ?? {};
    const inlineColor = (el as HTMLElement).style?.getPropertyValue("color");
    const inlineFill = (el as HTMLElement).style?.getPropertyValue("fill");
    const merged: Style = { ...defaults, ...own };
    if (inlineColor) merged.color = inlineColor;
    if (inlineFill) merged.fill = inlineFill;
    return { ...merged, getPropertyValue: (k: string) => merged[k] ?? "" };
  }) as unknown as typeof win.getComputedStyle;
  Object.assign(win, { innerWidth: 960, innerHeight: 540 }, extra);
  const canvas = extra.__canvas;
  if (canvas) {
    (
      win as unknown as { HTMLCanvasElement: { prototype: { getContext: () => unknown } } }
    ).HTMLCanvasElement.prototype.getContext = () => canvas;
  }
  win.eval(CONTRAST_GUARD);
  return {
    doc: win.document,
    run: () => (win.__contrastGuard as () => number)(),
    soon: () => (win.__contrastGuardSoon as () => void)(),
    seek: (t) => (win.__contrastGuardSeek as (t: number) => void)(t),
    marks: (times) => (win.__contrastGuardMarks as (times: number[]) => void)(times),
    el: (id) => win.document.getElementById(id) as HTMLElement,
  };
}

describe("scene contrast guard", () => {
  it("corrects white text on a yellow fill and restores it when the fill changes", () => {
    const styles: Record<string, Style> = {
      card: { backgroundColor: "rgb(255, 214, 10)" },
      label: { color: "rgb(255, 255, 255)" },
    };
    const env = setup(`<div id="card"><span id="label">Sun</span></div>`, styles);
    expect(env.run()).toBe(1);
    expect(env.el("label").style.color).toBe("rgb(28, 27, 25)");
    styles.card.backgroundColor = "rgb(10, 10, 10)";
    expect(env.run()).toBe(0);
    expect(env.el("label").style.color).toBe("");
  });

  it("leaves readable text untouched", () => {
    const env = setup(`<p id="p">Hello</p>`, { p: { color: "rgb(28, 27, 25)" } });
    expect(env.run()).toBe(0);
    expect(env.el("p").getAttribute("style")).toBeNull();
  });

  it("accepts 3:1 for large text but not for body text", () => {
    const grey = "rgb(140, 140, 140)";
    const env = setup(`<h1 id="big">A</h1><p id="small">B</p>`, {
      big: { color: grey, fontSize: "40px" },
      small: { color: grey },
    });
    expect(env.run()).toBe(1);
    expect(env.el("big").style.color).toBe("");
    expect(env.el("small").style.color).not.toBe("");
  });

  it("falls back to black or white when no token reaches the threshold", () => {
    const env = setup(`<p id="p">x</p>`, { p: { color: "rgb(250, 250, 250)", backgroundColor: "rgb(255, 255, 255)" } });
    env.doc.documentElement.id = "";
    expect(env.run()).toBe(1);
    expect(env.el("p").style.color).toBe("rgb(28, 27, 25)");
  });

  it("composites translucent backgrounds up the ancestor chain", () => {
    const env = setup(`<div id="a"><div id="b"><p id="t">T</p></div></div>`, {
      a: { backgroundColor: "rgb(20, 20, 20)" },
      b: { backgroundColor: "rgba(255, 255, 255, 0.1)" },
      t: { color: "rgb(40, 40, 40)" },
    });
    expect(env.run()).toBe(1);
    expect(env.el("t").style.color).toBe("rgb(255, 255, 255)");
  });

  it("uses the shape under SVG text when elementsFromPoint is available", () => {
    const dom = setup(`<svg id="svg"><circle id="sun" cx="5" cy="5" r="5"></circle><text id="lbl">Sun</text></svg>`, {
      sun: { fill: "rgb(255, 214, 10)" },
      lbl: { fill: "rgb(255, 255, 255)" },
    });
    const sun = dom.el("sun");
    const lbl = dom.el("lbl");
    (dom.doc as unknown as { elementsFromPoint: () => Element[] }).elementsFromPoint = () => [lbl, sun];
    (lbl as unknown as { getBoundingClientRect: () => object }).getBoundingClientRect = () => ({
      left: 10,
      top: 10,
      width: 40,
      height: 20,
    });
    expect(dom.run()).toBe(1);
    expect(lbl.style.getPropertyValue("fill")).toBe("rgb(28, 27, 25)");
  });

  it("does not touch elements whose colour is tweened by GSAP", () => {
    const env = setup(
      `<p id="p">x</p>`,
      { p: { color: "rgb(255, 255, 255)", backgroundColor: "rgb(255, 214, 10)" } },
      { gsap: { getTweensOf: () => [{ vars: { color: "#fff" } }] } },
    );
    expect(env.run()).toBe(0);
    expect(env.el("p").style.color).toBe("");
  });

  it("skips hidden and fully transparent text", () => {
    const env = setup(`<p id="h">a</p><p id="o">b</p>`, {
      h: { color: "rgb(255,255,255)", visibility: "hidden" },
      o: { color: "rgb(255,255,255)", opacity: "0" },
    });
    expect(env.run()).toBe(0);
  });

  it("treats a gradient worst-case across all colour stops", () => {
    const styles: Record<string, Style> = {
      g: { backgroundImage: "linear-gradient(90deg, rgb(20, 20, 20), rgb(120, 120, 120))" },
      t: { color: "rgb(200, 200, 200)" },
    };
    const env = setup(`<div id="g"><span id="t">Hi</span></div>`, styles);
    expect(env.run()).toBe(1);
    expect(env.el("t").style.color).toBe("rgb(255, 255, 255)");
  });

  it("does not invent a fix when no colour clears every gradient stop", () => {
    const env = setup(`<div id="g"><span id="t">Hi</span></div>`, {
      g: { backgroundImage: "linear-gradient(90deg, rgb(10, 10, 10), rgb(255, 214, 10))" },
      t: { color: "rgb(255, 255, 255)" },
    });
    expect(env.run()).toBe(0);
  });

  it("leaves text alone when it clears every gradient stop", () => {
    const env = setup(`<div id="g"><span id="t">Hi</span></div>`, {
      g: { backgroundImage: "linear-gradient(rgb(10, 10, 10), rgb(30, 30, 60))" },
      t: { color: "rgb(255, 255, 255)" },
    });
    expect(env.run()).toBe(0);
  });

  it("skips elements over a gradient with an unparseable stop", () => {
    const env = setup(`<div id="g"><span id="t">Hi</span></div>`, {
      g: { backgroundImage: "linear-gradient(rgb(10, 10, 10), oklch(0.8 0.1 90))" },
      t: { color: "rgb(255, 255, 255)" },
    });
    expect(env.run()).toBe(0);
  });

  it("resolves oklch backgrounds through a canvas round-trip and skips safely without one", () => {
    const styles: Record<string, Style> = {
      c: { backgroundColor: "oklch(0.88 0.17 95)" },
      t: { color: "rgb(255, 255, 255)" },
    };
    const body = `<div id="c"><span id="t">Hi</span></div>`;
    const seen: string[] = [];
    const withCanvas = setup(body, styles, {
      __canvas: canvas([255, 214, 10, 255], () => true, { onSet: (v) => seen.push(v) }),
    });
    expect(withCanvas.run()).toBe(1);
    expect(seen).toContain("oklch(0.88 0.17 95)");
    const without = setup(body, styles);
    expect(without.run()).toBe(0);
  });

  it("evaluates dark themes against --stage, never white", () => {
    const dark: Style = { ...TOKENS, "--stage": "#0b0d12", "--ink": "#f2f2f2", "--panel": "#161a22" };
    const env = setup(`<p id="p">x</p>`, { p: { color: "rgb(40, 44, 52)" } }, {}, dark);
    expect(env.run()).toBe(1);
    expect(env.el("p").style.color).toBe("rgb(242, 242, 242)");
    const ok = setup(`<p id="p">x</p>`, { p: { color: "rgb(240, 240, 240)" } }, {}, dark);
    expect(ok.run()).toBe(0);
  });

  it.each([
    ["hex3", "#0b1"],
    ["hex8", "#0b0d12ff"],
    ["rgb", "rgb(11, 13, 18)"],
    ["rgba", "rgba(11, 13, 18, 1)"],
    ["srgb", "color(srgb 0.043 0.051 0.07)"],
  ])("parses %s token values", (_n, stage) => {
    const tokens: Style = { ...TOKENS, "--stage": stage, "--ink": "#f2f2f2" };
    const env = setup(`<p id="p">x</p>`, { p: { color: "rgb(255, 255, 255)" } }, {}, tokens);
    expect(env.run()).toBe(stage === "#0b1" ? 1 : 0);
  });

  it("does not assume white when --stage is missing and the page is dark", () => {
    const tokens: Style = {};
    const env = setup(`<p id="p">x</p>`, { p: { color: "rgb(255, 255, 255)" } }, {}, tokens);
    expect(env.run()).toBe(1);
  });

  it("skips foreground alpha 0, background-clip text and an explicit text fill colour", () => {
    const env = setup(`<p id="a">a</p><p id="b">b</p><p id="c">c</p>`, {
      a: { color: "rgba(255, 255, 255, 0)", backgroundColor: "rgb(255, 214, 10)" },
      b: { color: "rgb(255, 255, 255)", backgroundColor: "rgb(255, 214, 10)", webkitBackgroundClip: "text" },
      c: {
        color: "rgb(255, 255, 255)",
        backgroundColor: "rgb(255, 214, 10)",
        webkitTextFillColor: "rgb(0, 0, 255)",
      },
    });
    expect(env.run()).toBe(0);
  });

  it("walks ancestors for colour tweens but ignores non-colour tweens", () => {
    const styles: Record<string, Style> = {
      p: { backgroundColor: "rgb(255, 214, 10)" },
      t: { color: "rgb(255, 255, 255)" },
    };
    const body = `<div id="p"><span id="t">x</span></div>`;
    const colour = setup(body, styles, {
      gsap: { getTweensOf: (el: Element) => (el.id === "p" ? [{ vars: { color: "#000" } }] : []) },
    });
    expect(colour.run()).toBe(0);
    const plain = setup(body, styles, {
      gsap: {
        getTweensOf: (el: Element) => (el.id === "p" ? [{ vars: { opacity: 0, backgroundColor: "#000" } }] : []),
      },
    });
    expect(plain.run()).toBe(1);
  });

  it("reads everything before writing anything and caches style reads per element", () => {
    const reads: number[] = [];
    const holder: { env?: Env } = {};
    const opacityReads = new Map<string, number>();
    const body = Array.from({ length: 6 }, (_v, i) => `<p id="e${i}">x</p>`).join("");
    const styles: Record<string, Style> = {};
    for (let i = 0; i < 6; i++) styles[`e${i}`] = { color: "rgb(255, 255, 255)", backgroundColor: "rgb(255, 214, 10)" };
    const env = setup(body, styles, {}, TOKENS, (el) => {
      if (el.id) opacityReads.set(el.id, (opacityReads.get(el.id) ?? 0) + 1);
      reads.push(holder.env ? holder.env.doc.querySelectorAll("[data-composition-id] [style]").length : 0);
    });
    holder.env = env;
    reads.length = 0;
    expect(env.run()).toBe(6);
    expect(Math.max(...reads)).toBe(0);
    for (const n of opacityReads.values()) expect(n).toBeLessThanOrEqual(4);
  });

  it("coalesces scheduled runs to one per frame and runs synchronously on demand", () => {
    const frames: Array<() => void> = [];
    const cancelled: number[] = [];
    const styles: Record<string, Style> = { p: { color: "rgb(255, 255, 255)", backgroundColor: "rgb(255, 214, 10)" } };
    const env = setup(`<p id="p">x</p>`, styles, {
      requestAnimationFrame: (fn: () => void) => frames.push(fn),
      cancelAnimationFrame: (n: number) => cancelled.push(n),
    });
    env.soon();
    env.soon();
    env.soon();
    expect(frames).toHaveLength(1);
    expect(env.el("p").style.color).toBe("");
    frames[0]();
    expect(env.el("p").style.color).not.toBe("");
    styles.p.backgroundColor = "rgb(10, 10, 10)";
    env.soon();
    expect(frames).toHaveLength(2);
    expect(env.run()).toBe(0);
    expect(cancelled).toEqual([2]);
    expect(env.el("p").style.color).toBe("");
  });

  it("returns null instead of opaque black for colour strings the canvas rejects", () => {
    const styles: Record<string, Style> = {
      c: { backgroundColor: "oklch(nonsense)" },
      t: { color: "rgb(255, 255, 255)" },
    };
    const painted: string[] = [];
    const env = setup(`<div id="c"><span id="t">Hi</span></div>`, styles, {
      __canvas: canvas([0, 0, 0, 255], (v) => /^#[0-9a-f]{6}$/i.test(v) || /^oklch\([\d. ]+\)$/i.test(v), {
        onFill: (v) => painted.push(v),
      }),
    });
    expect(env.run()).toBe(0);
    expect(env.el("t").style.color).toBe("");
    expect(painted).toEqual([]);
    styles.c.backgroundColor = "oklch(0 0 0)";
    expect(env.run()).toBe(0);
    expect(painted).toEqual(["oklch(0 0 0)"]);
  });

  it("ignores a non-ancestor overlay hit at the text centre and uses the ancestor chain", () => {
    const styles: Record<string, Style> = {
      overlay: { backgroundColor: "rgb(10, 10, 10)", pointerEvents: "none" },
      label: { color: "rgb(255, 255, 255)", pointerEvents: "none" },
    };
    const env = setup(`<div id="card"><span id="label">Sun</span></div><div id="overlay"></div>`, styles);
    const overlay = env.el("overlay");
    (env.doc as unknown as { elementsFromPoint: () => Element[] }).elementsFromPoint = () => [overlay];
    (env.el("label") as unknown as { getBoundingClientRect: () => object }).getBoundingClientRect = () => ({
      left: 10,
      top: 10,
      width: 40,
      height: 20,
    });
    expect(env.run()).toBe(1);
    expect(env.el("label").style.color).toBe("rgb(28, 27, 25)");
  });

  it("uses the ancestor chain when the text centre is off the viewport", () => {
    const styles: Record<string, Style> = {
      card: { backgroundColor: "rgb(255, 214, 10)" },
      dark: { backgroundColor: "rgb(10, 10, 10)" },
      label: { color: "rgb(255, 255, 255)" },
    };
    const env = setup(`<div id="card"><span id="label">Sun</span></div><div id="dark"></div>`, styles);
    const label = env.el("label");
    const dark = env.el("dark");
    const probe = vi.fn(() => [label, dark]);
    (env.doc as unknown as { elementsFromPoint: () => Element[] }).elementsFromPoint = probe;
    (label as unknown as { getBoundingClientRect: () => object }).getBoundingClientRect = () => ({
      left: 2000,
      top: 10,
      width: 40,
      height: 20,
    });
    expect(env.run()).toBe(1);
    expect(label.style.color).toBe("rgb(28, 27, 25)");
    expect(probe).not.toHaveBeenCalled();
  });

  describe("seek scheduling", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    function playing(): { env: Env; styles: Record<string, Style>; frames: Array<() => void>; flush(): void } {
      vi.useFakeTimers();
      const frames: Array<() => void> = [];
      const styles: Record<string, Style> = {
        p: { color: "rgb(255, 255, 255)", backgroundColor: "rgb(255, 214, 10)" },
      };
      const env = setup(`<p id="p">x</p>`, styles, {
        Date,
        setTimeout,
        clearTimeout,
        requestAnimationFrame: (fn: () => void) => frames.push(fn),
        cancelAnimationFrame: () => {},
      });
      const flush = () => {
        for (const fn of frames.splice(0)) fn();
      };
      return { env, styles, frames, flush };
    }

    it("runs at most once every 250 ms while seeks stream in and checks the final state", () => {
      const { env, styles, frames, flush } = playing();
      env.run();
      expect(env.el("p").style.color).toBe("rgb(28, 27, 25)");
      styles.p.backgroundColor = "rgb(10, 10, 10)";
      for (let i = 1; i <= 10; i++) {
        vi.advanceTimersByTime(16);
        env.seek(i * 0.016);
        flush();
      }
      expect(env.el("p").style.color).toBe("rgb(28, 27, 25)");
      expect(frames).toHaveLength(0);
      vi.advanceTimersByTime(89);
      expect(frames).toHaveLength(0);
      vi.advanceTimersByTime(1);
      expect(frames).toHaveLength(1);
      flush();
      expect(env.el("p").style.color).toBe("");
      styles.p.backgroundColor = "rgb(255, 214, 10)";
      vi.advanceTimersByTime(300);
      env.seek(0.5);
      expect(frames).toHaveLength(1);
      env.seek(0.51);
      expect(frames).toHaveLength(1);
      flush();
      expect(env.el("p").style.color).toBe("rgb(28, 27, 25)");
      expect(vi.getTimerCount()).toBe(0);
    });

    it("runs immediately when the scene time crosses a label since the last pass", () => {
      const { env, styles, frames } = playing();
      env.marks([1, 2]);
      env.run();
      styles.p.backgroundColor = "rgb(10, 10, 10)";
      vi.advanceTimersByTime(10);
      env.seek(0.5);
      expect(env.el("p").style.color).toBe("rgb(28, 27, 25)");
      vi.advanceTimersByTime(10);
      env.seek(1);
      expect(env.el("p").style.color).toBe("");
      expect(vi.getTimerCount()).toBe(0);
      styles.p.backgroundColor = "rgb(255, 214, 10)";
      vi.advanceTimersByTime(10);
      env.seek(1.5);
      expect(env.el("p").style.color).toBe("");
      vi.advanceTimersByTime(10);
      env.seek(0.9);
      expect(env.el("p").style.color).toBe("rgb(28, 27, 25)");
      expect(frames).toHaveLength(0);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("lets a synchronous pass cancel a pending throttled pass", () => {
      const { env, frames } = playing();
      env.run();
      vi.advanceTimersByTime(10);
      env.seek(0.1);
      expect(vi.getTimerCount()).toBe(1);
      env.run();
      expect(vi.getTimerCount()).toBe(0);
      vi.advanceTimersByTime(1000);
      expect(frames).toHaveLength(0);
    });
  });
});
