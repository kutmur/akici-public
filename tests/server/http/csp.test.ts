import { describe, expect, it } from "vitest";
import { nullLogger } from "../../../src/server/adapters/log";
import type { Container } from "../../../src/server/container";
import { contentSecurityPolicy, createApp, sceneFrameCsp } from "../../../src/server/http/app";

describe("contentSecurityPolicy", () => {
  it("allows only Turnstile and Clerk img when nothing is configured", () => {
    expect(contentSecurityPolicy()).toBe(
      "default-src 'self'; " +
        "script-src 'self' https://challenges.cloudflare.com; " +
        "style-src 'self' 'unsafe-inline'; " +
        "img-src 'self' data: blob: https://img.clerk.com; " +
        "media-src 'self' blob:; " +
        "connect-src 'self' https://challenges.cloudflare.com; " +
        "frame-src 'self' https://challenges.cloudflare.com; " +
        "worker-src 'self' blob:; " +
        "font-src 'self' data:; " +
        "frame-ancestors 'self'; " +
        "object-src 'none'; " +
        "base-uri 'self'; " +
        "form-action 'self'",
    );
  });

  it("script-src never has 'unsafe-inline'", () => {
    const scriptSrc = (csp: string): string[] =>
      (csp.split("; ").find((d) => d.startsWith("script-src ")) ?? "").split(" ").slice(1);
    for (const opts of [undefined, { clerkHost: "clerk.example.com" }]) {
      expect(scriptSrc(contentSecurityPolicy(opts))).not.toContain("'unsafe-inline'");
    }
    const csp = contentSecurityPolicy();
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(csp).toContain("form-action 'self'");
  });

  it("adds the Clerk host and the CDN origin where they are needed", () => {
    const csp = contentSecurityPolicy({ clerkHost: "clerk.example.com", cdnBaseUrl: "https://cdn.example.com/base/" });
    expect(csp).toContain(
      "script-src 'self' https://clerk.example.com https://challenges.cloudflare.com https://*.protect.clerk.com;",
    );
    expect(csp).toContain(
      "frame-src 'self' https://challenges.cloudflare.com https://clerk.example.com https://*.protect.clerk.com;",
    );
    expect(csp).toContain(
      "connect-src 'self' https://clerk.example.com https://challenges.cloudflare.com https://*.protect.clerk.com:* https://cdn.example.com;",
    );
    expect(csp).toContain("media-src 'self' blob: https://cdn.example.com;");
  });

  it("never allows a blanket https: source and ignores an unusable CDN url", () => {
    for (const csp of [contentSecurityPolicy(), contentSecurityPolicy({ cdnBaseUrl: "not a url" })]) {
      expect(csp.split(/[\s;]+/)).not.toContain("https:");
      expect(csp).not.toContain("not a url");
    }
  });

  it("adds the Sentry ingest origin to connect-src only", () => {
    const csp = contentSecurityPolicy({ sentryOrigin: "https://o1.ingest.sentry.io" });
    expect(csp).toContain("connect-src 'self' https://challenges.cloudflare.com https://o1.ingest.sentry.io;");
    expect(csp.split("https://o1.ingest.sentry.io")).toHaveLength(2);
  });

  it("adds Simple Analytics sources only when enabled", () => {
    const on = contentSecurityPolicy({ simpleAnalytics: true });
    expect(on).toContain("script-src 'self' https://challenges.cloudflare.com https://scripts.simpleanalyticscdn.com;");
    expect(on).toContain("connect-src 'self' https://challenges.cloudflare.com https://queue.simpleanalyticscdn.com;");
    expect(on).toContain("img-src 'self' data: blob: https://img.clerk.com https://queue.simpleanalyticscdn.com;");
    const off = contentSecurityPolicy({ simpleAnalytics: false });
    expect(off).toBe(contentSecurityPolicy());
    expect(off).not.toContain("simpleanalytics");
  });

  it("is what the app sends, from its configuration", async () => {
    const c = { dbHealthy: async () => true } as unknown as Container;
    const csp = { clerkHost: "clerk.example.com" };
    const app = createApp({ getContainer: () => c, logger: nullLogger, csp });
    const res = await app.request("/healthz");
    expect(res.headers.get("content-security-policy")).toBe(contentSecurityPolicy(csp));
  });

  describe("scene frame", () => {
    const directives = (csp: string): Map<string, string[]> =>
      new Map(csp.split("; ").map((d) => [d.split(" ")[0] ?? "", d.split(" ").slice(1)]));
    const appFor = () =>
      createApp({
        getContainer: () => ({ dbHealthy: async () => true }) as unknown as Container,
        logger: nullLogger,
      });

    it("allows inline scripts only in its own policy, with nothing else open", () => {
      const d = directives(sceneFrameCsp());
      expect(d.get("default-src")).toEqual(["'none'"]);
      expect(d.get("script-src")).toEqual(["'unsafe-inline'"]);
      expect(d.get("connect-src")).toEqual(["'none'"]);
      expect(d.get("frame-ancestors")).toEqual(["'self'"]);
      expect(d.get("base-uri")).toEqual(["'none'"]);
      expect(sceneFrameCsp()).not.toContain("https:");
    });

    it("serves /scene-frame with that policy and leaves the main policy alone", async () => {
      const app = appFor();
      const frame = await app.request("/scene-frame");
      expect(frame.status).toBe(200);
      expect(frame.headers.get("content-type")).toContain("text/html");
      expect(frame.headers.get("content-security-policy")).toBe(sceneFrameCsp());
      expect(frame.headers.get("x-content-type-options")).toBe("nosniff");
      expect(await frame.text()).toContain("__bootScene");

      const main = await app.request("/healthz");
      const mainCsp = main.headers.get("content-security-policy") ?? "";
      expect(mainCsp).toBe(contentSecurityPolicy());
      expect(directives(mainCsp).get("script-src")).not.toContain("'unsafe-inline'");
      expect(directives(mainCsp).get("frame-src")).toContain("'self'");
    });
  });
});
