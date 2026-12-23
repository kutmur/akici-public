// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { CodeSlide } from "../../src/markup/types";
import type { SlideTrack } from "../../src/timeline/compile";
import { CodeView } from "../../src/player/views/code-view";
import type { PlayerLang } from "../../src/player/i18n";

function build(lines: number, visible: number, lang?: PlayerLang) {
  const slide = {
    type: "code",
    anchor: "c",
    title: "T",
    text: "",
    says: [],
    language: "js",
    filename: "",
    code: Array.from({ length: lines }, (_v, i) => `line${i + 1}`).join("\n"),
  } as CodeSlide;
  const track = { index: 0, slide, start: 0, end: 5, says: [], cues: [] } as unknown as SlideTrack;
  const view = new CodeView(slide, { track, scale: () => 1, lang });
  const priv = view as unknown as {
    visible: number;
    lineH: number;
    fitted: boolean;
    scrollTo(r: [number, number] | null): void;
    above: HTMLElement;
    below: HTMLElement;
    wrap: HTMLElement;
  };
  priv.visible = visible;
  priv.lineH = 30;
  priv.fitted = true;
  return { view, priv };
}

describe("CodeView.scrollTo", () => {
  it("shows no pills when everything fits", () => {
    const { priv } = build(5, 10);
    priv.scrollTo([2, 3]);
    expect(priv.above.hidden).toBe(true);
    expect(priv.below.hidden).toBe(true);
    expect(priv.wrap.style.transform).toBe("");
  });

  it("leads the active range by a third of the spare room", () => {
    const { priv } = build(40, 10);
    priv.scrollTo([20, 21]);
    expect(priv.wrap.style.transform).toBe(`translateY(${-(19 - Math.floor(8 / 3)) * 30}px)`);
  });

  it("clamps at the top and the bottom", () => {
    const { priv } = build(40, 10);
    priv.scrollTo([1, 1]);
    expect(priv.wrap.style.transform).toBe("");
    expect(priv.above.hidden).toBe(true);
    expect(priv.below.hidden).toBe(false);
    priv.scrollTo([40, 40]);
    expect(priv.wrap.style.transform).toBe(`translateY(${-30 * 30}px)`);
    expect(priv.below.hidden).toBe(true);
    expect(priv.above.hidden).toBe(false);
  });

  it("uses singular and plural pill text in English", () => {
    const { priv } = build(11, 10, "en");
    priv.scrollTo([1, 1]);
    expect(priv.below.textContent).toBe("v 1 more line below");
    priv.scrollTo([11, 11]);
    expect(priv.above.textContent).toBe("^ 1 more line above");
    const many = build(20, 10, "en");
    many.priv.scrollTo([1, 1]);
    expect(many.priv.below.textContent).toBe("v 10 more lines below");
  });

  it("renders the pills in Turkish for Turkish explainers", () => {
    const { priv } = build(20, 10, "tr");
    priv.scrollTo([1, 1]);
    expect(priv.below.textContent).toBe("v 10 satır daha aşağıda");
  });

  it("re-applies the current range after the fonts refit", async () => {
    const { view, priv } = build(40, 10, "en");
    let release!: () => void;
    Object.defineProperty(document, "fonts", {
      value: { ready: new Promise<void>((r) => (release = r)) },
      configurable: true,
    });
    const body = (view as unknown as { body: HTMLElement }).body;
    Object.defineProperty(body, "clientHeight", { value: 300, configurable: true });
    Object.defineProperty(body, "clientWidth", { value: 800, configurable: true });
    Object.defineProperty(body, "scrollHeight", { value: 300, configurable: true });
    Object.defineProperty(body, "scrollWidth", { value: 800, configurable: true });
    body.style.paddingTop = "0px";
    priv.fitted = false;
    view.update(0, { t: 0, anchor: "c", lines: [30, 31] });
    release();
    await Promise.resolve();
    await Promise.resolve();
    expect(priv.wrap.style.transform).not.toBe("");
    expect(priv.above.hidden).toBe(false);
    Reflect.deleteProperty(document, "fonts");
  });
});
