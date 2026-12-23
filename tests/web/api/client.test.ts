import { afterEach, describe, expect, it, vi } from "vitest";
import {
  acceptTerms,
  adminJobAction,
  ApiError,
  apiBase,
  apiUrl,
  assetFetch,
  assertApiBase,
  assetUrl,
  cancelJob,
  createJob,
  deleteJob,
  fetchAssetText,
  getAdminReports,
  getExplainer,
  getExplainerList,
  getConfig,
  getFeedback,
  getGallery,
  getJob,
  getJobArtifacts,
  getJobResult,
  getMe,
  getMine,
  jobEventsUrl,
  openJobEvents,
  parseApiBase,
  putFeedback,
  reportExplainer,
  request,
  setTokenGetter,
} from "../../../src/web/api/client";

interface Call {
  url: string;
  init: RequestInit;
}

function stubFetch(respond: () => Response | Promise<Response>): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return Promise.resolve(respond());
  });
  return calls;
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  setTokenGetter(undefined);
});

describe("parseApiBase", () => {
  it("treats empty as same origin", () => {
    expect(parseApiBase(undefined)).toBe("");
    expect(parseApiBase("")).toBe("");
  });
  it("accepts absolute http(s) urls without trailing slash", () => {
    expect(parseApiBase("https://api.example.com")).toBe("https://api.example.com");
    expect(parseApiBase("http://localhost:8787")).toBe("http://localhost:8787");
  });
  it("rejects relative, non-http and trailing slash values", () => {
    expect(() => parseApiBase("/api")).toThrow();
    expect(() => parseApiBase("api.example.com")).toThrow();
    expect(() => parseApiBase("ftp://example.com")).toThrow();
    expect(() => parseApiBase("https://api.example.com/")).toThrow();
    expect(() => parseApiBase(5)).toThrow();
  });
  it("reads the env at call time", () => {
    expect(apiBase()).toBe("");
    vi.stubEnv("VITE_API_BASE_URL", "https://api.example.com");
    expect(apiBase()).toBe("https://api.example.com");
    vi.stubEnv("VITE_API_BASE_URL", "https://api.example.com/");
    expect(() => apiBase()).toThrow();
  });
});

describe("assertApiBase", () => {
  it("passes for a valid or empty base and throws for an invalid one", () => {
    expect(() => assertApiBase()).not.toThrow();
    vi.stubEnv("VITE_API_BASE_URL", "https://api.example.com");
    expect(() => assertApiBase()).not.toThrow();
    vi.stubEnv("VITE_API_BASE_URL", "not a url");
    expect(() => assertApiBase()).toThrow();
  });
});

describe("apiUrl and assetUrl", () => {
  it("joins paths to the base", () => {
    expect(apiUrl("/api/me")).toBe("/api/me");
    expect(apiUrl("api/me")).toBe("/api/me");
    vi.stubEnv("VITE_API_BASE_URL", "https://api.example.com");
    expect(apiUrl("/api/me")).toBe("https://api.example.com/api/me");
    expect(apiUrl("api/me")).toBe("https://api.example.com/api/me");
  });
  it("rewrites only root-relative asset urls", () => {
    vi.stubEnv("VITE_API_BASE_URL", "https://api.example.com");
    expect(assetUrl("/files/a.xml")).toBe("https://api.example.com/files/a.xml");
    expect(assetUrl("https://cdn.example.com/a.xml")).toBe("https://cdn.example.com/a.xml");
    expect(assetUrl("//cdn.example.com/a.xml")).toBe("//cdn.example.com/a.xml");
  });
});

describe("request", () => {
  it("sends same-origin credentials without a base and include with one", async () => {
    const calls = stubFetch(() => json({ ok: true }));
    await request("GET", "/api/me");
    expect(calls[0]?.init.credentials).toBe("same-origin");
    vi.stubEnv("VITE_API_BASE_URL", "https://api.example.com");
    await request("GET", "/api/me");
    expect(calls[1]?.url).toBe("https://api.example.com/api/me");
    expect(calls[1]?.init.credentials).toBe("include");
  });
  it("sets json headers, body and bearer token from the getter", async () => {
    const calls = stubFetch(() => json({}));
    setTokenGetter(() => Promise.resolve("tok"));
    await request("POST", "/api/x", { body: { a: 1 } });
    const init = calls[0]?.init;
    expect(init?.method).toBe("POST");
    expect(init?.body).toBe('{"a":1}');
    expect(init?.headers).toMatchObject({ "content-type": "application/json", authorization: "Bearer tok" });
  });
  it("prefers an explicit token and allows null to skip auth", async () => {
    const calls = stubFetch(() => json({}));
    setTokenGetter(() => Promise.resolve("getter"));
    await request("GET", "/api/x", { token: "explicit" });
    await request("GET", "/api/x", { token: null });
    expect(calls[0]?.init.headers).toMatchObject({ authorization: "Bearer explicit" });
    expect(calls[1]?.init.headers).not.toHaveProperty("authorization");
  });
  it("survives a throwing token getter", async () => {
    const calls = stubFetch(() => json({}));
    setTokenGetter(() => Promise.reject(new Error("x")));
    await request("GET", "/api/x");
    expect(calls[0]?.init.headers).not.toHaveProperty("authorization");
  });
  it("maps a json error envelope", async () => {
    stubFetch(() =>
      json({ error: { code: "RATE_LIMITED", message: "slow", hint: "h" } }, 429, { "retry-after": "30" }),
    );
    const err = await request("GET", "/api/x").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({
      status: 429,
      code: "RATE_LIMITED",
      message: "slow",
      extra: { hint: "h" },
      retryAfterSec: 30,
    });
  });
  it("maps a non-json 502", async () => {
    stubFetch(() => new Response("<html>bad gateway</html>", { status: 502 }));
    const err = await request("GET", "/api/x").catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 502, code: "HTTP_ERROR", extra: {} });
  });
  it("maps a network failure to NETWORK", async () => {
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("offline")));
    const err = await request("GET", "/api/x").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 0, code: "NETWORK", message: "offline" });
  });
  it("lets aborts through untouched", async () => {
    vi.stubGlobal("fetch", () => Promise.reject(new DOMException("aborted", "AbortError")));
    const err = await request("GET", "/api/x").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DOMException);
  });
  it("maps a 2xx with an invalid json body to BAD_RESPONSE", async () => {
    stubFetch(() => new Response("<html>proxy</html>", { status: 200 }));
    const err = await request("GET", "/api/x").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 200, code: "BAD_RESPONSE" });
  });
  it("returns undefined for an empty success body", async () => {
    stubFetch(() => new Response(null, { status: 202 }));
    expect(await request("POST", "/api/x")).toBeUndefined();
  });
});

describe("endpoint functions", () => {
  async function run(fn: () => Promise<unknown>, respond: () => Response = () => json({})) {
    const calls = stubFetch(respond);
    await fn();
    const call = calls[0];
    if (!call) throw new Error("no call");
    return { url: call.url, method: call.init.method, body: call.init.body, headers: call.init.headers };
  }

  it("config, me, terms", async () => {
    expect(await run(() => getConfig())).toMatchObject({ url: "/api/config", method: "GET" });
    expect(await run(() => getMe())).toMatchObject({ url: "/api/me", method: "GET" });
    expect(
      await run(() => acceptTerms({ version: "v1", termsAccepted: true, crossBorderConsent: true, adult: true })),
    ).toMatchObject({
      url: "/api/terms/accept",
      method: "POST",
      body: '{"version":"v1","termsAccepted":true,"crossBorderConsent":true,"adult":true}',
    });
  });

  it("jobs", async () => {
    const created = await run(() => createJob({ prompt: "p", language: "tr" }, { turnstileToken: "ts" }));
    expect(created).toMatchObject({ url: "/api/jobs", method: "POST", body: '{"prompt":"p","language":"tr"}' });
    expect(created.headers).toMatchObject({ "content-type": "application/json" });
    expect(await run(() => getJob("a/b"))).toMatchObject({ url: "/api/jobs/a%2Fb", method: "GET" });
    expect(await run(() => cancelJob("j1"))).toMatchObject({ url: "/api/jobs/j1/cancel", method: "POST" });
    expect(await run(() => deleteJob("j1"))).toMatchObject({ url: "/api/jobs/j1", method: "DELETE" });
    expect(await run(() => getMine())).toMatchObject({ url: "/api/jobs/mine", method: "GET" });
    expect(await run(() => getMine({ cursor: "c 1" }))).toMatchObject({ url: "/api/jobs/mine?cursor=c+1" });
    expect(await run(() => getJobArtifacts("j1"))).toMatchObject({ url: "/api/jobs/j1/artifacts" });
    expect(
      await run(
        () => getJobResult("j1"),
        () => new Response("<x/>"),
      ),
    ).toMatchObject({
      url: "/api/jobs/j1/result",
      method: "GET",
    });
  });

  it("gallery, explainer, report, feedback, explainer list", async () => {
    expect(await run(() => getGallery({ q: " kara delik ", cursor: "c" }))).toMatchObject({
      url: "/api/gallery?q=kara+delik&cursor=c",
    });
    expect(await run(() => getGallery())).toMatchObject({ url: "/api/gallery" });
    expect(await run(() => getExplainer("a b"))).toMatchObject({ url: "/api/a/a%20b", method: "GET" });
    expect(await run(() => reportExplainer("s", { reason: "spam" }))).toMatchObject({
      url: "/api/a/s/report",
      method: "POST",
      body: '{"reason":"spam"}',
    });
    expect(await run(() => getFeedback("s"))).toMatchObject({ url: "/api/a/s/feedback", method: "GET" });
    expect(await run(() => putFeedback("s", { rating: 5 }))).toMatchObject({
      url: "/api/a/s/feedback",
      method: "PUT",
      body: '{"rating":5}',
    });
    expect(await run(() => getExplainerList())).toMatchObject({ url: "/api/anlatimlar", method: "GET" });
  });

  it("admin", async () => {
    expect(await run(() => getAdminReports({ cursor: "x" }))).toMatchObject({ url: "/api/admin/reports?cursor=x" });
    expect(await run(() => adminJobAction("a b", "ban-owner"))).toMatchObject({
      url: "/api/admin/jobs/a%20b/ban-owner",
      method: "POST",
    });
    expect(await run(() => adminJobAction("s", "hide"))).toMatchObject({ url: "/api/admin/jobs/s/hide" });
    expect(await run(() => adminJobAction("s", "restore"))).toMatchObject({ url: "/api/admin/jobs/s/restore" });
    expect(await run(() => adminJobAction("a b", "delete"))).toMatchObject({
      url: "/api/admin/jobs/a%20b",
      method: "DELETE",
    });
  });

  it("prefixes every path with the base", async () => {
    vi.stubEnv("VITE_API_BASE_URL", "https://api.example.com");
    expect(await run(() => getMe())).toMatchObject({ url: "https://api.example.com/api/me" });
  });

  it("fetches assets by url", async () => {
    const calls = stubFetch(() => new Response("<xml/>"));
    expect(await fetchAssetText("/files/a.xml")).toBe("<xml/>");
    expect(calls[0]?.url).toBe("/files/a.xml");
    expect(calls[0]?.init.headers).not.toHaveProperty("authorization");
    stubFetch(() => new Response("no", { status: 404 }));
    await expect(fetchAssetText("/files/a.xml")).rejects.toMatchObject({ status: 404 });
  });

  it("assetFetch omits credentials and keeps the caller's init", async () => {
    const calls = stubFetch(() => new Response("{}"));
    await assetFetch("https://api.example.com/files/m.json", { cache: "no-cache", credentials: "include" });
    expect(calls[0]?.init).toMatchObject({ cache: "no-cache", credentials: "omit" });
  });

  it("fetches assets without credentials or a bearer, same-origin or cross-origin", async () => {
    setTokenGetter(async () => "tok");
    const same = stubFetch(() => new Response("<xml/>"));
    await fetchAssetText("/files/a.xml");
    expect(same[0]?.init.credentials).toBe("omit");
    expect(same[0]?.init.headers).not.toHaveProperty("authorization");
    vi.stubEnv("VITE_API_BASE_URL", "https://api.example.com");
    const cross = stubFetch(() => new Response("<xml/>"));
    await fetchAssetText("/files/a.xml");
    await fetchAssetText("https://cdn.example.com/a.xml");
    expect(cross.map((c) => c.url)).toEqual(["https://api.example.com/files/a.xml", "https://cdn.example.com/a.xml"]);
    for (const c of cross) {
      expect(c.init.credentials).toBe("omit");
      expect(c.init.headers).not.toHaveProperty("authorization");
    }
    const api = stubFetch(() => json({}));
    await getMe();
    expect(api[0]?.init.credentials).toBe("include");
  });
});

describe("job events", () => {
  it("builds the url from the base", () => {
    expect(jobEventsUrl("a/b")).toBe("/api/jobs/a%2Fb/events");
    vi.stubEnv("VITE_API_BASE_URL", "https://api.example.com");
    expect(jobEventsUrl("j1")).toBe("https://api.example.com/api/jobs/j1/events");
  });
  it("uses withCredentials only with a base", () => {
    const seen: Array<{ url: string; init: EventSourceInit | undefined }> = [];
    class FakeEventSource {
      constructor(url: string, init?: EventSourceInit) {
        seen.push({ url, init });
      }
    }
    vi.stubGlobal("EventSource", FakeEventSource);
    openJobEvents("j1");
    vi.stubEnv("VITE_API_BASE_URL", "https://api.example.com");
    openJobEvents("j1");
    expect(seen[0]?.init?.withCredentials).toBe(false);
    expect(seen[1]?.init?.withCredentials).toBe(true);
    expect(seen[1]?.url).toBe("https://api.example.com/api/jobs/j1/events");
  });
});
