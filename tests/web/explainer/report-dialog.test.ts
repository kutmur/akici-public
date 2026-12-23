// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { translate } from "../../../src/web/i18n";

vi.mock("../../../src/web/auth/config", () => ({
  useConfig: () => ({
    clerkPublishableKey: null,
    turnstileSiteKey: "site-key-test",
    fakeAuth: true,
    termsVersion: "v-test",
  }),
}));
vi.mock("../../../src/web/state/prefs", () => ({
  useI18n: () => ({ lang: "en", setLang: () => undefined, t: (k: never) => translate("en", k) }),
}));

const { ReportDialog } = await import("../../../src/web/features/explainer/ReportDialog");

interface RenderOpts {
  sitekey: string;
  callback: (token: string) => void;
}

const flags = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
let prior: boolean | undefined;
let root: Root;
let host: HTMLElement;
let rendered: RenderOpts[];
let fetchSpy: ReturnType<typeof vi.fn<typeof fetch>>;

beforeEach(async () => {
  prior = flags.IS_REACT_ACT_ENVIRONMENT;
  flags.IS_REACT_ACT_ENVIRONMENT = true;
  rendered = [];
  window.turnstile = {
    render: (_el, opts) => {
      rendered.push(opts);
      return "widget-1";
    },
    reset: () => undefined,
    remove: () => undefined,
  };
  fetchSpy = vi.fn<typeof fetch>(async () => new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetchSpy);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root.render(createElement(ReportDialog, { slug: "abc123def456", open: true, onOpenChange: () => undefined }));
  });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  delete window.turnstile;
  vi.unstubAllGlobals();
  if (prior === undefined) delete flags.IS_REACT_ACT_ENVIRONMENT;
  else flags.IS_REACT_ACT_ENVIRONMENT = prior;
});

const byId = (id: string): HTMLElement | null => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

describe("ReportDialog Turnstile", () => {
  it("shows err.TURNSTILE_PENDING and sends no request while the site key is set but no token exists yet", async () => {
    expect(rendered.map((r) => r.sitekey)).toEqual(["site-key-test"]);
    const submit = byId("report-submit");
    expect(submit).not.toBeNull();
    await act(async () => {
      submit?.click();
    });
    expect(byId("report-error")?.textContent).toBe(translate("en", "err.TURNSTILE_PENDING"));
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("sends the report with the token once the widget has produced one", async () => {
    act(() => rendered[0]?.callback("tok-ready"));
    await act(async () => {
      byId("report-submit")?.click();
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] ?? [];
    expect(String(url)).toContain("/api/a/abc123def456/report");
    expect(new Headers(init?.headers).get("x-turnstile-token")).toBe("tok-ready");
    expect(byId("report-error")).toBeNull();
  });
});
