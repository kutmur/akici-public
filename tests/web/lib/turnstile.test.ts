// @vitest-environment jsdom
import { act, createElement, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTurnstile, type TurnstileAction } from "../../../src/web/lib/turnstile";

describe("useTurnstile", () => {
  const flags = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  let priorAct: boolean | undefined;
  beforeEach(() => {
    priorAct = flags.IS_REACT_ACT_ENVIRONMENT;
    flags.IS_REACT_ACT_ENVIRONMENT = true;
  });
  afterEach(() => {
    if (priorAct === undefined) delete flags.IS_REACT_ACT_ENVIRONMENT;
    else flags.IS_REACT_ACT_ENVIRONMENT = priorAct;
    delete window.turnstile;
  });

  it.each<TurnstileAction>(["generate", "report"])("renders the widget with action %s", async (action) => {
    const render = vi.fn(() => "w1");
    window.turnstile = { render, reset: vi.fn(), remove: vi.fn() };
    function Probe(): ReactElement {
      const ts = useTurnstile("site-key", action);
      return createElement("div", { ref: ts.containerRef });
    }
    const host = document.createElement("div");
    const root = createRoot(host);
    await act(async () => root.render(createElement(Probe)));
    expect(render).toHaveBeenCalledTimes(1);
    expect(render.mock.calls[0]).toEqual([
      expect.any(HTMLElement),
      expect.objectContaining({ sitekey: "site-key", action }),
    ]);
    act(() => root.unmount());
  });
});
