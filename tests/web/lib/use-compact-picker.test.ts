// @vitest-environment jsdom
import { act, createElement, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useCompactPicker } from "../../../src/web/lib/compact-picker";

type Listener = () => void;

function installMatchMedia(state: { coarse: boolean; width: number }) {
  const listeners = new Set<Listener>();
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: (query: string) => ({
      get matches() {
        if (query.includes("pointer: coarse")) return state.coarse;
        const m = /max-width: (\d+)px/.exec(query);
        return m ? state.width <= Number(m[1]) : false;
      },
      addEventListener: (_t: string, cb: Listener) => void listeners.add(cb),
      removeEventListener: (_t: string, cb: Listener) => void listeners.delete(cb),
    }),
  });
  return { fire: () => listeners.forEach((l) => l()), listeners };
}

function mountHook() {
  const seen: boolean[] = [];
  function Probe(): ReactElement {
    seen.push(useCompactPicker());
    return createElement("span");
  }
  const host = document.createElement("div");
  const root = createRoot(host);
  act(() => root.render(createElement(Probe)));
  return { seen, unmount: () => act(() => root.unmount()) };
}

describe("useCompactPicker", () => {
  const flags = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  let priorAct: boolean | undefined;
  beforeEach(() => {
    priorAct = flags.IS_REACT_ACT_ENVIRONMENT;
    flags.IS_REACT_ACT_ENVIRONMENT = true;
  });
  afterEach(() => {
    if (priorAct === undefined) delete flags.IS_REACT_ACT_ENVIRONMENT;
    else flags.IS_REACT_ACT_ENVIRONMENT = priorAct;
    delete (window as { matchMedia?: unknown }).matchMedia;
  });

  it("re-renders when a matchMedia change event fires", () => {
    const state = { coarse: false, width: 1280 };
    const media = installMatchMedia(state);
    const { seen, unmount } = mountHook();
    expect(seen.at(-1)).toBe(false);
    state.width = 500;
    act(() => media.fire());
    expect(seen.at(-1)).toBe(true);
    state.width = 1280;
    state.coarse = true;
    act(() => media.fire());
    expect(seen.at(-1)).toBe(false);
    unmount();
    expect(media.listeners.size).toBe(0);
  });
});
