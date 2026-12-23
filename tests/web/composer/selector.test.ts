// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Selector, type SelectorItem } from "../../../src/web/features/composer/Selector";

const items: SelectorItem[] = [
  { id: "a", label: "A", logo: "", group: "", disabledReason: "capped", testId: "opt-a" },
  { id: "b", label: "B", logo: "", group: "", testId: "opt-b" },
  { id: "c", label: "C", logo: "", group: "", testId: "opt-c" },
];

const flags = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
let prior: boolean | undefined;
let root: Root;
let host: HTMLElement;

beforeEach(() => {
  prior = flags.IS_REACT_ACT_ENVIRONMENT;
  flags.IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: (query: string) => ({
      matches: query.includes("max-width"),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root.render(
      createElement(Selector, {
        items,
        value: "a",
        ariaLabel: "Model",
        triggerTestId: "trigger",
        onChange: () => undefined,
      }),
    ),
  );
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  delete (window as { matchMedia?: unknown }).matchMedia;
  if (prior === undefined) delete flags.IS_REACT_ACT_ENVIRONMENT;
  else flags.IS_REACT_ACT_ENVIRONMENT = prior;
});

const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;

describe("sheet radiogroup with a locked selected row", () => {
  it("keeps the selected locked row checked, skips it with arrows, and falls back the tab stop", () => {
    act(() => byId("trigger").click());
    const a = byId("opt-a");
    const b = byId("opt-b");
    const c = byId("opt-c");
    expect(a.getAttribute("aria-checked")).toBe("true");
    expect(a.getAttribute("tabindex")).toBe("-1");
    expect(b.getAttribute("tabindex")).toBe("0");
    const group = document.querySelector('[role="radiogroup"]')!;
    const press = (init: KeyboardEventInit) =>
      act(() => void group.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })));
    b.focus();
    press({ key: "ArrowDown" });
    expect(document.activeElement).toBe(c);
    press({ key: "ArrowDown" });
    expect(document.activeElement).toBe(b);
    press({ key: "ArrowUp" });
    expect(document.activeElement).toBe(c);
    press({ key: "Home" });
    expect(document.activeElement).toBe(b);
  });

  it("ignores navigation keys while Alt, Ctrl or Meta is held", () => {
    act(() => byId("trigger").click());
    const b = byId("opt-b");
    b.focus();
    const group = document.querySelector('[role="radiogroup"]')!;
    for (const mod of ["altKey", "ctrlKey", "metaKey"] as const) {
      const ev = new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true, [mod]: true });
      act(() => void group.dispatchEvent(ev));
      expect(document.activeElement).toBe(b);
      expect(ev.defaultPrevented).toBe(false);
    }
  });
});
