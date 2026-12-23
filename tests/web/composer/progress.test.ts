// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseJob } from "../../../src/app/home/api";
import { ProgressPanel } from "../../../src/web/features/composer/Progress";
import { PrefsProvider } from "../../../src/web/state/prefs";

const flags = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
let prior: boolean | undefined;
let root: Root;
let host: HTMLElement;

beforeEach(() => {
  prior = flags.IS_REACT_ACT_ENVIRONMENT;
  flags.IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }),
  });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
  flags.IS_REACT_ACT_ENVIRONMENT = prior;
});

function render(status: string, queuePosition?: number): void {
  act(() =>
    root.render(
      createElement(
        PrefsProvider,
        null,
        createElement(ProgressPanel, { topic: "Topic", status, queuePosition, startedAt: Date.now(), running: true }),
      ),
    ),
  );
}

const queueText = () => host.querySelector('[data-testid="queue-position"]')?.textContent ?? null;

describe("ProgressPanel queue position", () => {
  it("shows the Turkish queue position while the job is queued", () => {
    render("queued", 3);
    expect(queueText()).toBe("Sırada: 3.");
  });

  it("shows the English queue position when the language is English", () => {
    localStorage.setItem("akici.lang", "en");
    render("queued", 1);
    expect(queueText()).toBe("In queue: 1.");
  });

  it("falls back to the stage message once the job leaves the queue", () => {
    render("queued", 2);
    expect(queueText()).toBe("Sırada: 2.");
    render("llm", 2);
    expect(queueText()).toBeNull();
    expect(host.textContent).toContain("Senaryo yazılıyor");
  });

  it("shows the stage message while queued without a known position", () => {
    render("queued");
    expect(queueText()).toBeNull();
  });
});

describe("parseJob queue position", () => {
  const base = { id: "job-1", input: { prompt: "p", language: "tr" }, createdAt: 1, updatedAt: 1 };

  it("keeps a positive integer position on a queued job", () => {
    expect(parseJob({ ...base, status: "queued", queuePosition: 4 })?.queuePosition).toBe(4);
  });

  it("drops the position on a running job or when it is not a positive integer", () => {
    expect(parseJob({ ...base, status: "llm", queuePosition: 4 })?.queuePosition).toBeUndefined();
    expect(parseJob({ ...base, status: "queued", queuePosition: 0 })?.queuePosition).toBeUndefined();
    expect(parseJob({ ...base, status: "queued", queuePosition: 1.5 })?.queuePosition).toBeUndefined();
    expect(parseJob({ ...base, status: "queued", queuePosition: "2" })?.queuePosition).toBeUndefined();
  });
});
