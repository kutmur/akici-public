import vm from "node:vm";
import { describe, expect, it } from "vitest";
import {
  BLOCKED_ELEMENTS,
  buildSceneHostDocument,
  buildSceneLoad,
  deferSceneScripts,
  parseSceneEvent,
  SCENE_FRAME_PATH,
  SVG_GEOMETRY_SHIM,
} from "../src/player/scene-runtime";

describe("scene runtime", () => {
  it("turns scene scripts into inert blocks so they run after layout", () => {
    const out = deferSceneScripts(
      `<div data-composition-id="a"></div><script>box("#x")</script><SCRIPT defer>y()</SCRIPT>`,
    );
    expect(out).toBe(
      `<div data-composition-id="a"></div><script type="text/x-scene">box("#x")</script><script type="text/x-scene">y()</SCRIPT>`,
    );
  });

  it("serves the host at a fixed path and carries no scene content or library in it", () => {
    expect(SCENE_FRAME_PATH).toBe("/scene-frame");
    const doc = buildSceneHostDocument();
    expect(doc).toContain("window.__bootScene");
    expect(doc).not.toContain("gsap.timeline");
    expect(doc).not.toContain("srcdoc");
  });

  it("builds the load message with deferred scripts", () => {
    const m = buildSceneLoad("<div></div><script>a()</script>", "--ink:#000;", {
      gsap: "var g=1;",
      toolkit: "var k=1;",
    });
    expect(m).toEqual({
      __scene: true,
      cmd: "load",
      html: `<div></div><script type="text/x-scene">a()</script>`,
      themeCss: "--ink:#000;",
      gsap: "var g=1;",
      toolkit: "var k=1;",
    });
  });
});

describe("parseSceneEvent", () => {
  it("accepts well-formed events", () => {
    expect(parseSceneEvent({ __scene: true, type: "hello" })).toEqual({ type: "hello" });
    expect(parseSceneEvent({ __scene: true, type: "ack", seq: 3 })).toEqual({ type: "ack", seq: 3 });
    expect(parseSceneEvent({ __scene: true, type: "error", message: "boom" })).toEqual({
      type: "error",
      message: "boom",
    });
    expect(parseSceneEvent({ __scene: true, type: "ready", labels: [["a", 0.5]], duration: 2 })).toEqual({
      type: "ready",
      labels: [["a", 0.5]],
      duration: 2,
    });
  });

  it("rejects anything else", () => {
    const bad: unknown[] = [
      null,
      undefined,
      "ready",
      42,
      {},
      { type: "hello" },
      { __scene: false, type: "hello" },
      { __scene: true },
      { __scene: true, type: "unknown" },
      { __scene: true, type: "ack" },
      { __scene: true, type: "ack", seq: "1" },
      { __scene: true, type: "ack", seq: Infinity },
      { __scene: true, type: "error", message: 5 },
      { __scene: true, type: "ready", labels: "x", duration: 1 },
      { __scene: true, type: "ready", labels: [["a"]], duration: 1 },
      { __scene: true, type: "ready", labels: [["a", NaN]], duration: 1 },
      { __scene: true, type: "ready", labels: [], duration: -1 },
      { __scene: true, type: "ready", labels: [], duration: "1" },
    ];
    for (const data of bad) expect(parseSceneEvent(data)).toBeNull();
  });

  it("truncates a long error message", () => {
    const e = parseSceneEvent({ __scene: true, type: "error", message: "x".repeat(5000) });
    expect(e?.type === "error" && e.message.length).toBe(500);
  });
});

interface HostHarness {
  deliver(data: unknown, source: unknown): void;
  posted: unknown[];
  parent: object;
  body: { innerHTML: string; textContent: string; appendChild(node: { html: string }): void };
  selectors: string[];
  headScripts: string[];
  booted: number;
}

function loaderScript(): string {
  const scripts = [...buildSceneHostDocument().matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1] ?? "");
  return scripts[scripts.length - 1] ?? "";
}

function runHost(): HostHarness {
  const posted: unknown[] = [];
  const parent = { postMessage: (m: unknown) => posted.push(m) };
  const listeners: Array<(e: { data: unknown; source: unknown }) => void> = [];
  const body = {
    innerHTML: "",
    textContent: "",
    appendChild(node: { html: string }) {
      body.innerHTML = node.html;
    },
  };
  const selectors: string[] = [];
  const headScripts: string[] = [];
  const harness: HostHarness = { posted, parent, body, selectors, headScripts, booted: 0, deliver: () => {} };
  const mk = (tag: string) => {
    if (tag !== "template") return { textContent: "" };
    const content = {
      html: "",
      querySelectorAll: (sel: string) => {
        selectors.push(sel);
        return [];
      },
    };
    return {
      content,
      set innerHTML(v: string) {
        content.html = v;
      },
    };
  };
  const sandbox = {
    parent,
    addEventListener: (_: string, fn: (e: { data: unknown; source: unknown }) => void) => listeners.push(fn),
    document: {
      createElement: mk,
      head: { appendChild: (n: { textContent: string }) => headScripts.push(n.textContent) },
      body,
    },
    window: {
      __bootScene: () => {
        harness.booted++;
      },
    },
  };
  vm.runInNewContext(loaderScript(), sandbox);
  harness.deliver = (data, source) => listeners.forEach((fn) => fn({ data, source }));
  return harness;
}

describe("scene host loader", () => {
  const load = {
    __scene: true,
    cmd: "load",
    html: "<p>x</p>",
    themeCss: "--ink:#000;",
    gsap: "var g=1;",
    toolkit: "var k=1;",
  };

  it("announces itself to its parent", () => {
    expect(runHost().posted).toEqual([{ __scene: true, type: "hello" }]);
  });

  it("mounts a load message that comes from its parent", () => {
    const h = runHost();
    h.deliver(load, h.parent);
    expect(h.body.innerHTML).toBe("<p>x</p>");
    expect(h.booted).toBe(1);
  });

  it("injects the theme, gsap and the toolkit in that order", () => {
    const h = runHost();
    h.deliver(load, h.parent);
    expect(h.headScripts).toEqual([":root{--ink:#000;}", "var g=1;", "var k=1;"]);
  });

  it("refuses a load without the toolkit", () => {
    const h = runHost();
    const { toolkit: _toolkit, ...incomplete } = load;
    h.deliver(incomplete, h.parent);
    expect(h.booted).toBe(0);
  });

  it("ignores a load from any other window", () => {
    const h = runHost();
    h.deliver(load, {});
    h.deliver(load, null);
    expect(h.booted).toBe(0);
    expect(h.body.innerHTML).toBe("");
  });

  it("ignores malformed loads and loads only once", () => {
    const h = runHost();
    h.deliver({ ...load, html: 5 }, h.parent);
    h.deliver({ ...load, cmd: "seek" }, h.parent);
    h.deliver({ ...load, __scene: false }, h.parent);
    h.deliver(null, h.parent);
    expect(h.booted).toBe(0);
    h.deliver(load, h.parent);
    h.deliver({ ...load, html: "<p>y</p>" }, h.parent);
    expect(h.booted).toBe(1);
    expect(h.body.innerHTML).toBe("<p>x</p>");
  });
});

describe("svg geometry shim", () => {
  const animated = { baseVal: { value: 1 } };

  function makeWindow() {
    class Line {
      attrs: Record<string, string> = {};
      setAttribute(k: string, v: string): void {
        this.attrs[k] = v;
      }
    }
    for (const name of ["x1", "y1", "x2", "y2"]) {
      Object.defineProperty(Line.prototype, name, { configurable: true, get: () => animated });
    }
    class Frozen {}
    Object.defineProperty(Frozen.prototype, "r", { configurable: false, get: () => animated });
    const win: Record<string, unknown> = { SVGLineElement: Line, SVGCircleElement: Frozen };
    win.window = win;
    return { win, Line, Frozen };
  }

  it("turns assignments into setAttribute while keeping the animated getter", () => {
    const { win, Line } = makeWindow();
    vm.runInNewContext(`"use strict";${SVG_GEOMETRY_SHIM}`, win);
    const line = new Line();
    expect(() => {
      (line as unknown as Record<string, unknown>).x2 = 50;
    }).not.toThrow();
    expect(line.attrs.x2).toBe("50");
    (line as unknown as Record<string, unknown>).y1 = "7";
    expect(line.attrs.y1).toBe("7");
    expect((line as unknown as Record<string, unknown>).x2).toBe(animated);
  });

  it("is idempotent and skips non-configurable getters", () => {
    const { win, Line, Frozen } = makeWindow();
    vm.runInNewContext(SVG_GEOMETRY_SHIM, win);
    const first = Object.getOwnPropertyDescriptor(Line.prototype, "x2");
    expect(() => vm.runInNewContext(SVG_GEOMETRY_SHIM, win)).not.toThrow();
    expect(Object.getOwnPropertyDescriptor(Line.prototype, "x2")).toEqual(first);
    expect(Object.getOwnPropertyDescriptor(Frozen.prototype, "r")?.set).toBeUndefined();
  });

  it("is installed in the host document before the helpers", () => {
    const doc = buildSceneHostDocument();
    expect(doc.indexOf("SVGLineElement")).toBeGreaterThan(-1);
    expect(doc.indexOf("SVGLineElement")).toBeLessThan(doc.indexOf("window.__timelines"));
  });
});

describe("scene runtime blocked elements", () => {
  it("strips navigation and embedding elements before the scene loads", () => {
    const out = deferSceneScripts(
      `<div>a</div><meta http-equiv="refresh" content="0"><a href="/x">go</a><form action="/y"><input></form><iframe src="z"></iframe><link rel="stylesheet" href="q"><object data="o"></object><embed src="e"><base href="/b"><p>keep</p><script>var s = "<a href=x>";</script>`,
    );
    for (const tag of ["<meta", '<a href="', "<form", "<iframe", "<link", "<object", "<embed", "<base"]) {
      expect(out.toLowerCase()).not.toContain(tag);
    }
    expect(out).toContain("<div>a</div>");
    expect(out).toContain("<p>keep</p>");
    expect(out).toContain('var s = "<a href=x>";');
  });

  it("the loader queries every blocked element before mounting", () => {
    const h = runHost();
    h.deliver({ __scene: true, cmd: "load", html: "<p>x</p>", themeCss: "", gsap: "", toolkit: "" }, h.parent);
    expect(h.selectors).toHaveLength(1);
    for (const tag of BLOCKED_ELEMENTS) expect(h.selectors[0]?.split(",")).toContain(tag);
    expect(h.body.innerHTML).toBe("<p>x</p>");
  });
});
