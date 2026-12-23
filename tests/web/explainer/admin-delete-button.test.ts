// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExplainerResponse, MeResponse } from "../../../src/shared/contracts";

const state = vi.hoisted(() => ({ me: null as MeResponse | null }));

vi.mock("../../../src/web/api/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../../src/web/api/client")>();
  const explainer: ExplainerResponse = {
    slug: "AbCdEfGhIjKl",
    title: "Fotosentez",
    durationS: 42,
    voice: "ece",
    createdAt: "2026-01-01T00:00:00.000Z",
    visibility: "public",
    isOwner: false,
    explainerUrl: "/files/jobs/x/explainer.xml",
    manifestUrl: null,
  };
  return {
    ...real,
    getExplainer: vi.fn(async () => explainer),
    getFeedback: vi.fn(async () => ({ feedback: null })),
  };
});

vi.mock("../../../src/web/state/me", () => ({
  useMe: () => ({ me: state.me, refresh: async () => undefined }),
}));

vi.mock("../../../src/web/auth/context", () => ({
  useAuthApi: () => ({
    isLoaded: true,
    isSignedIn: state.me !== null,
    userId: state.me?.user?.id ?? null,
    signIn: () => undefined,
  }),
}));

const { ExplainerPage } = await import("../../../src/web/features/explainer");
const { PrefsProvider } = await import("../../../src/web/state/prefs");

function meAs(role: "user" | "admin"): MeResponse {
  return {
    user: { id: "u1", email: null, role, termsAccepted: true, banned: false },
    needsSignIn: false,
    needsTerms: false,
    quota: null,
    capacityLeft: true,
    llm: { models: [], defaultModel: null, geminiAvailable: true },
    termsVersion: "v1",
  };
}

const flags = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
let prior: boolean | undefined;
let root: Root;
let host: HTMLElement;

beforeEach(() => {
  prior = flags.IS_REACT_ACT_ENVIRONMENT;
  flags.IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.setItem("akici.lang", "tr");
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
  state.me = null;
  if (prior === undefined) delete flags.IS_REACT_ACT_ENVIRONMENT;
  else flags.IS_REACT_ACT_ENVIRONMENT = prior;
});

async function renderPage(): Promise<void> {
  await act(async () => {
    root.render(createElement(PrefsProvider, null, createElement(ExplainerPage, { slug: "AbCdEfGhIjKl" })));
  });
  await vi.waitFor(() => expect(host.querySelector('[data-testid="explainer-page"]')).not.toBeNull());
}

const deleteButton = (): HTMLElement | null => host.querySelector('[data-testid="admin-delete"]');

describe("ExplainerPage admin delete control", () => {
  it("shows the Sil button to an admin", async () => {
    state.me = meAs("admin");
    await renderPage();
    expect(deleteButton()?.textContent).toBe("Sil");
  });

  it("hides the Sil button from a signed-in non-admin", async () => {
    state.me = meAs("user");
    await renderPage();
    expect(host.querySelector('[data-testid="report-button"]')).not.toBeNull();
    expect(deleteButton()).toBeNull();
  });

  it("hides the Sil button from an anonymous visitor", async () => {
    state.me = null;
    await renderPage();
    expect(deleteButton()).toBeNull();
  });
});
