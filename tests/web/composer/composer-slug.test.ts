// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PublicJob } from "../../../src/app/home/api";
import { SLUG_RETRY_MS } from "../../../src/web/features/composer/cache";
import { translate, type MessageKey } from "../../../src/web/i18n";

const calls: string[] = [];
const watchers: Array<(job: PublicJob) => void> = [];
const getJob = vi.fn<(id: string) => Promise<PublicJob>>();
const getMine = vi.fn<() => Promise<{ items: Array<{ id: string; slug: string }>; nextCursor: null }>>();

vi.mock("../../../src/app/home/api", () => ({
  JOB_ID: /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/,
  cancelJob: async () => "accepted",
  getJob: (id: string) => {
    calls.push("get");
    return getJob(id);
  },
  listExplainers: async () => [],
  parseJob: () => undefined,
  watchJob: (_id: string, onJob: (job: PublicJob) => void) => {
    watchers.push(onJob);
    return () => undefined;
  },
}));
vi.mock("../../../src/web/api/client", () => ({
  createJob: async () => ({}),
  getMine: () => {
    calls.push("mine");
    return getMine();
  },
  isApiFailure: () => false,
}));
vi.mock("../../../src/web/auth/config", () => ({ useConfig: () => ({ turnstileSiteKey: null }) }));
vi.mock("../../../src/web/auth/context", () => ({ useAuthApi: () => ({ signIn: () => undefined }) }));
vi.mock("../../../src/web/state/me", () => ({ useMe: () => ({ me: null, refresh: async () => undefined }) }));
vi.mock("../../../src/web/state/nav", () => ({ navigate: () => undefined }));
vi.mock("../../../src/web/lib/turnstile", () => ({
  useTurnstile: () => ({ token: () => "t", refresh: () => undefined, containerRef: { current: null } }),
}));
vi.mock("../../../src/web/state/prefs", () => ({
  useI18n: () => ({ lang: "en", setLang: () => undefined, t: (k: MessageKey) => translate("en", k) }),
}));
vi.mock("sonner", () => ({ toast: { success: () => undefined, error: () => undefined } }));
vi.mock("../../../src/web/features/composer/ModelSelect", () => ({ ModelSelect: () => null }));
vi.mock("../../../src/web/features/composer/VoiceSelect", () => ({ VoiceSelect: () => null }));
vi.mock("../../../src/web/features/composer/Progress", () => ({ ProgressPanel: () => null }));

const { Composer } = await import("../../../src/web/features/composer");

const JOB = "job-1";
const readyJob: PublicJob = {
  id: JOB,
  input: { prompt: "Hash tables", language: "en" },
  status: "ready",
  createdAt: 1,
  updatedAt: 2,
};

const flags = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
let prior: boolean | undefined;
let root: Root | undefined;
let host: HTMLElement;

const byId = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const mineCalls = () => calls.filter((c) => c === "mine").length;

async function flush(ms = 0): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function mountReady(): Promise<void> {
  sessionStorage.setItem("akici:composer-job", JSON.stringify({ id: JOB, prompt: "Hash tables", at: 1 }));
  root = createRoot(host);
  act(() => root?.render(createElement(Composer)));
  expect(watchers).toHaveLength(1);
  act(() => watchers[0]?.(readyJob));
  await flush();
}

beforeEach(() => {
  vi.useFakeTimers();
  prior = flags.IS_REACT_ACT_ENVIRONMENT;
  flags.IS_REACT_ACT_ENVIRONMENT = true;
  calls.length = 0;
  watchers.length = 0;
  getJob.mockReset();
  getMine.mockReset();
  getJob.mockResolvedValue(readyJob);
  getMine.mockRejectedValue(new Error("down"));
  host = document.createElement("div");
  document.body.appendChild(host);
});

afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  host.remove();
  sessionStorage.clear();
  vi.useRealTimers();
  if (prior === undefined) delete flags.IS_REACT_ACT_ENVIRONMENT;
  else flags.IS_REACT_ACT_ENVIRONMENT = prior;
});

const total = SLUG_RETRY_MS.reduce((a, b) => a + b, 0);

describe("composer slug fallback", () => {
  it("shows a pending link, retries GET job then /mine a bounded number of times, then offers a retry", async () => {
    await mountReady();
    expect(byId("gen-play")?.dataset.state).toBe("pending");
    expect(byId("gen-play")?.hasAttribute("href")).toBe(false);
    expect(calls.indexOf("get")).toBeLessThan(calls.indexOf("mine"));
    await flush(total + 1_000);
    expect(mineCalls()).toBe(SLUG_RETRY_MS.length);
    const pattern = calls.filter((c, i) => c === "mine" || calls[i + 1] === "mine");
    expect(pattern).toEqual(SLUG_RETRY_MS.flatMap(() => ["get", "mine"]));
    expect(byId("gen-play")).toBeNull();
    expect(byId("gen-play-retry")).not.toBeNull();
    await flush(60_000);
    expect(mineCalls()).toBe(SLUG_RETRY_MS.length);
  });

  it("the retry button starts a fresh lookup that can recover the link", async () => {
    await mountReady();
    await flush(total + 1_000);
    getMine.mockResolvedValue({ items: [{ id: JOB, slug: "found_it" }], nextCursor: null });
    act(() => byId("gen-play-retry")?.click());
    await flush();
    expect(byId("gen-play")?.getAttribute("href")).toBe("/a/found_it");
    expect(byId("gen-play-retry")).toBeNull();
  });

  it("uses the slug from GET job without asking /mine", async () => {
    getJob.mockResolvedValue({ ...readyJob, slug: "from_get" });
    await mountReady();
    expect(byId("gen-play")?.getAttribute("href")).toBe("/a/from_get");
    expect(mineCalls()).toBe(0);
  });

  it("uses the slug from the ready event directly", async () => {
    sessionStorage.setItem("akici:composer-job", JSON.stringify({ id: JOB, prompt: "Hash tables", at: 1 }));
    root = createRoot(host);
    act(() => root?.render(createElement(Composer)));
    act(() => watchers[0]?.({ ...readyJob, slug: "from_sse" }));
    await flush();
    expect(byId("gen-play")?.getAttribute("href")).toBe("/a/from_sse");
    expect(mineCalls()).toBe(0);
  });

  it("stops retrying on unmount and never updates state afterwards", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await mountReady();
    await flush(SLUG_RETRY_MS[1] ?? 0);
    const before = mineCalls();
    expect(before).toBeGreaterThanOrEqual(1);
    expect(before).toBeLessThan(SLUG_RETRY_MS.length);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    act(() => root?.unmount());
    root = undefined;
    expect(vi.getTimerCount()).toBe(0);
    await flush(60_000);
    expect(mineCalls()).toBe(before);
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });
});
