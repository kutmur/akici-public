// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LlmModelsInfo, MeResponse } from "../../../src/shared/contracts";
import { translate } from "../../../src/web/i18n";
import { ApiFailure } from "../../../src/web/lib/failure";

const state = vi.hoisted(() => ({
  me: null as MeResponse | null,
  refresh: vi.fn(async () => undefined),
  createJob: vi.fn(),
}));

vi.mock("../../../src/web/state/me", () => ({
  useMe: () => ({ me: state.me, refresh: state.refresh }),
}));
vi.mock("../../../src/web/state/prefs", () => ({
  useI18n: () => ({
    lang: "en",
    setLang: () => undefined,
    t: (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate("en", key, vars),
  }),
}));
vi.mock("../../../src/web/state/nav", () => ({ navigate: vi.fn() }));
vi.mock("../../../src/web/auth/config", () => ({ useConfig: () => ({ turnstileSiteKey: null }) }));
vi.mock("../../../src/web/auth/context", () => ({ useAuthApi: () => ({ signIn: vi.fn() }) }));
vi.mock("../../../src/web/lib/turnstile", () => ({
  useTurnstile: () => ({ containerRef: { current: null }, token: () => "tok", refresh: () => undefined }),
}));
vi.mock("../../../src/app/home/api", () => ({
  JOB_ID: /^[0-9a-f-]{36}$/,
  cancelJob: vi.fn(),
  getJob: vi.fn(),
  listExplainers: vi.fn(async () => []),
  parseJob: vi.fn(),
  watchJob: vi.fn(() => () => undefined),
}));
vi.mock("../../../src/web/api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/web/api/client")>()),
  createJob: state.createJob,
  getMine: vi.fn(async () => ({ items: [], nextCursor: null })),
}));

const { Composer } = await import("../../../src/web/features/composer/index");

const GEMINI = "gemini-3.6-flash";
const QWEN = "qwen3.8-flash-next";

function llm(geminiAvailable: boolean): LlmModelsInfo {
  return {
    geminiAvailable,
    defaultModel: geminiAvailable ? GEMINI : QWEN,
    models: [
      {
        id: GEMINI,
        provider: "gemini",
        label: "Gemini",
        lab: "Google",
        logo: "gemini-color",
        available: geminiAvailable,
      },
      { id: QWEN, provider: "evren", label: "Qwen", lab: "Alibaba Qwen", logo: "qwen-color", available: true },
    ],
  };
}

function me(geminiAvailable: boolean): MeResponse {
  return {
    user: { id: "u1", email: null, role: "user", termsAccepted: true, banned: false },
    needsSignIn: false,
    needsTerms: false,
    quota: { balance: 3, daily: 3, resetsAt: "2026-12-23T00:00:00+03:00" },
    capacityLeft: true,
    llm: llm(geminiAvailable),
    termsVersion: "v1",
  };
}

const flags = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
let prior: boolean | undefined;
let root: Root;
let host: HTMLElement;

const CAPPED = translate("en", "model.gemini.capped");

const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const must = (id: string): HTMLElement => {
  const el = byId(id);
  if (!el) throw new Error(`missing ${id}`);
  return el;
};
const render = () => act(() => root.render(createElement(Composer)));

function type(text: string): void {
  const input = must("prompt-input") as HTMLTextAreaElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  act(() => {
    setter?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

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
  Object.defineProperty(HTMLMediaElement.prototype, "pause", { configurable: true, value: () => undefined });
  localStorage.clear();
  sessionStorage.clear();
  state.refresh.mockClear();
  state.createJob.mockReset();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  delete (window as { matchMedia?: unknown }).matchMedia;
  if (prior === undefined) delete flags.IS_REACT_ACT_ENVIRONMENT;
  else flags.IS_REACT_ACT_ENVIRONMENT = prior;
});

describe("composer with the Gemini cap", () => {
  it("clears only the model when /api/me starts reporting the cap, keeps the prompt and voice, and blocks submit", () => {
    state.me = me(true);
    render();
    expect(must("model-select").dataset.value).toBe(GEMINI);
    type("How do hash tables work?");
    const voiceBefore = must("voice-select").dataset.value;
    expect((must("submit-button") as HTMLButtonElement).disabled).toBe(false);

    state.me = me(false);
    render();

    expect(must("model-select").dataset.value).toBe("");
    expect(must("model-select").textContent).toContain(translate("en", "model.select.placeholder"));
    expect((must("prompt-input") as HTMLTextAreaElement).value).toBe("How do hash tables work?");
    expect(must("voice-select").dataset.value).toBe(voiceBefore);
    const submit = must("submit-button") as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    expect(submit.getAttribute("aria-describedby")).toBe("model-required-note");
    expect(must("model-required").textContent).toBe(translate("en", "model.required"));
    expect(must("model-capped-note").textContent).toBe(CAPPED);

    act(() => must("model-select").click());
    const gemini = must(`model-option-${GEMINI}`);
    expect(gemini.getAttribute("aria-disabled")).toBe("true");
    expect(gemini.textContent).toContain(CAPPED);
    act(() => gemini.click());
    expect(must("model-select").dataset.value).toBe("");
    act(() => must(`model-option-${QWEN}`).click());

    expect(must("model-select").dataset.value).toBe(QWEN);
    expect((must("submit-button") as HTMLButtonElement).disabled).toBe(false);
    expect(byId("model-required")).toBeNull();
    expect((must("prompt-input") as HTMLTextAreaElement).value).toBe("How do hash tables work?");
    expect(state.createJob).not.toHaveBeenCalled();
  });

  it("starts with no model and never auto-selects EVREN when Gemini is the capped default", () => {
    state.me = me(false);
    render();
    expect(must("model-select").dataset.value).toBe("");
    type("Photosynthesis");
    expect((must("submit-button") as HTMLButtonElement).disabled).toBe(true);
    act(() => must("submit-button").click());
    expect(state.createJob).not.toHaveBeenCalled();
  });

  it("maps a GEMINI_CAPACITY_REACHED refusal to the cap message, keeps the prompt and clears only the model", async () => {
    state.me = me(true);
    state.createJob.mockRejectedValue(new ApiFailure(409, "GEMINI_CAPACITY_REACHED", "capped"));
    render();
    type("Why is the sky blue?");
    await act(async () => must("submit-button").click());

    expect(state.createJob).toHaveBeenCalledTimes(1);
    expect(state.createJob.mock.calls[0]?.[0]).toMatchObject({ prompt: "Why is the sky blue?", model: GEMINI });
    expect(must("composer-notice").textContent).toBe(translate("en", "err.GEMINI_CAPACITY_REACHED"));
    expect(translate("en", "err.GEMINI_CAPACITY_REACHED")).toBe(CAPPED);
    expect((must("prompt-input") as HTMLTextAreaElement).value).toBe("Why is the sky blue?");
    expect(must("model-select").dataset.value).toBe("");
    expect((must("submit-button") as HTMLButtonElement).disabled).toBe(true);
    expect(state.refresh).toHaveBeenCalled();
    expect(byId("model-capped-note")).toBeNull();

    state.me = me(true);
    render();
    expect(must("model-select").dataset.value).toBe("");
    expect((must("submit-button") as HTMLButtonElement).disabled).toBe(true);
    expect((must("prompt-input") as HTMLTextAreaElement).value).toBe("Why is the sky blue?");

    act(() => must("model-select").click());
    act(() => must(`model-option-${QWEN}`).click());
    expect(must("model-select").dataset.value).toBe(QWEN);
    expect(byId("composer-notice")).toBeNull();
    expect((must("submit-button") as HTMLButtonElement).disabled).toBe(false);
  });
});
