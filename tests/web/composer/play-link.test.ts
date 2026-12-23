// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlayLink, type PlayLinkProps } from "../../../src/web/features/composer/PlayLink";
import { translate } from "../../../src/web/i18n";
import type { MessageKey } from "../../../src/web/i18n";

const flags = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
let prior: boolean | undefined;
let root: Root;
let host: HTMLElement;

beforeEach(() => {
  prior = flags.IS_REACT_ACT_ENVIRONMENT;
  flags.IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  if (prior === undefined) delete flags.IS_REACT_ACT_ENVIRONMENT;
  else flags.IS_REACT_ACT_ENVIRONMENT = prior;
});

const t = (key: MessageKey) => translate("en", key);

function show(props: Partial<PlayLinkProps>): void {
  const all: PlayLinkProps = { slug: null, failed: false, onRetry: () => undefined, t, className: "btn", style: {} };
  act(() => root.render(createElement(PlayLink, { ...all, ...props })));
}

const byId = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);

describe("composer play link", () => {
  it("is pending without an href until a slug exists", () => {
    show({ slug: null });
    const link = byId("gen-play");
    expect(link).not.toBeNull();
    expect(link?.hasAttribute("href")).toBe(false);
    expect(link?.getAttribute("aria-disabled")).toBe("true");
    expect(link?.dataset.state).toBe("pending");
    expect(link?.textContent).toBe(translate("en", "gen.playPending"));
    expect(host.innerHTML).not.toContain("autoplay");
    expect(byId("gen-play-retry")).toBeNull();
  });

  it("links to the public page once the slug is known", () => {
    show({ slug: "abc_123" });
    const link = byId("gen-play");
    expect(link?.getAttribute("href")).toBe("/a/abc_123");
    expect(link?.hasAttribute("aria-disabled")).toBe(false);
    expect(link?.textContent).toBe(translate("en", "gen.play"));
  });

  it("never links to an unsafe slug", () => {
    show({ slug: "../evil" });
    expect(byId("gen-play")?.hasAttribute("href")).toBe(false);
  });

  it("offers a retry when the slug lookup finally failed", () => {
    const onRetry = vi.fn();
    show({ slug: null, failed: true, onRetry });
    expect(byId("gen-play")).toBeNull();
    const retry = byId("gen-play-retry");
    expect(retry?.textContent).toBe(translate("en", "gen.playRetry"));
    act(() => retry?.click());
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("sits in a polite live region and keeps a focusable element in every state", () => {
    show({ slug: null });
    const region = host.querySelector("[aria-live]");
    expect(region?.getAttribute("aria-live")).toBe("polite");
    expect(byId("gen-play")?.hasAttribute("aria-busy")).toBe(false);
    expect(byId("gen-play")?.tabIndex).toBe(0);
    show({ slug: null, failed: true });
    expect(region?.contains(byId("gen-play-retry"))).toBe(true);
    show({ slug: "abc" });
    expect(region?.contains(byId("gen-play"))).toBe(true);
  });

  it("keeps focus on the same link when a pending link resolves", () => {
    show({ slug: null });
    const pending = byId("gen-play");
    act(() => pending?.focus());
    show({ slug: "abc" });
    expect(byId("gen-play")).toBe(pending);
    expect(document.activeElement).toBe(pending);
    expect(pending?.getAttribute("href")).toBe("/a/abc");
  });

  it("moves focus to the new control when the focused one is replaced", () => {
    show({ slug: null, failed: true });
    act(() => byId("gen-play-retry")?.focus());
    show({ slug: null, failed: false });
    expect(document.activeElement).toBe(byId("gen-play"));
    show({ slug: null, failed: true });
    expect(document.activeElement).toBe(byId("gen-play-retry"));
  });

  it("does not steal focus when the user is elsewhere", () => {
    const outside = document.createElement("button");
    document.body.appendChild(outside);
    show({ slug: null, failed: true });
    act(() => byId("gen-play-retry")?.focus());
    act(() => outside.focus());
    show({ slug: "abc" });
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });

  it("has Turkish strings for the pending and retry states", () => {
    expect(translate("tr", "gen.playPending")).not.toBe(translate("en", "gen.playPending"));
    expect(translate("tr", "gen.playRetry")).not.toBe(translate("en", "gen.playRetry"));
  });
});
