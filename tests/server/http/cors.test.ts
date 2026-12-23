import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { stubAuth, stubJobStore } from "../../support/stub-auth";
import { systemClock } from "../../../src/server/adapters/clock";
import { nullLogger } from "../../../src/server/adapters/log";
import type { Container } from "../../../src/server/container";
import { contentSecurityPolicy, createApp } from "../../../src/server/http/app";
import { InMemoryJobRepository } from "../../../src/server/jobs/repository";

function appWith(cors: readonly string[] | undefined) {
  const repository = new InMemoryJobRepository(systemClock);
  const c = {
    repository,
    orchestrator: { cancel: () => false },
    jobStore: stubJobStore(repository, null),
    dbHealthy: async () => true,
    ...stubAuth({ signedIn: false }),
  } as unknown as Container;
  return createApp({
    getContainer: () => c,
    logger: nullLogger,
    publicBaseUrl: "https://own.example",
    corsAllowedOrigins: cors,
  });
}

const LISTED = "https://app.example";
const OTHER = "https://evil.example";

describe("cors off by default", () => {
  it("never sets CORS headers", async () => {
    const app = appWith(undefined);
    const get = await app.request("/api/config", { headers: { origin: LISTED } });
    expect(get.headers.get("access-control-allow-origin")).toBeNull();
    expect(get.headers.get("access-control-allow-credentials")).toBeNull();
    const pre = await app.request("/api/jobs", {
      method: "OPTIONS",
      headers: { origin: LISTED, "access-control-request-method": "POST" },
    });
    expect(pre.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("an empty list behaves like off", async () => {
    const res = await appWith([]).request("/api/config", { headers: { origin: LISTED } });
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("cors on", () => {
  const app = appWith([LISTED]);

  it("answers the preflight of a listed origin with credentials", async () => {
    const res = await app.request("/api/jobs", {
      method: "OPTIONS",
      headers: { origin: LISTED, "access-control-request-method": "POST" },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe(LISTED);
    expect(res.headers.get("access-control-allow-credentials")).toBe("true");
    expect(res.headers.get("access-control-allow-methods")).toContain("POST");
    expect(res.headers.get("access-control-allow-headers")).toContain("authorization");
    expect(res.headers.get("vary")).toContain("Origin");
  });

  it("does not answer the preflight of an unlisted origin", async () => {
    const res = await app.request("/api/jobs", {
      method: "OPTIONS",
      headers: { origin: OTHER, "access-control-request-method": "POST" },
    });
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
    expect(res.headers.get("access-control-allow-credentials")).toBeNull();
  });

  it("only a listed origin gets ACAO on real responses, including errors", async () => {
    const ok = await app.request("/api/config", { headers: { origin: LISTED } });
    expect(ok.headers.get("access-control-allow-origin")).toBe(LISTED);
    expect(ok.headers.get("access-control-allow-credentials")).toBe("true");
    const missing = await app.request("/api/nope", { headers: { origin: LISTED } });
    expect(missing.headers.get("access-control-allow-origin")).toBe(LISTED);
    const other = await app.request("/api/config", { headers: { origin: OTHER } });
    expect(other.headers.get("access-control-allow-origin")).toBeNull();
    const none = await app.request("/api/config");
    expect(none.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("csrf accepts the listed origin (even cross-site) and still rejects others", async () => {
    const post = (origin: string, site?: string) =>
      app.request("/api/jobs/x/cancel", {
        method: "POST",
        headers: { origin, ...(site ? { "sec-fetch-site": site } : {}) },
      });
    expect((await post(LISTED, "cross-site")).status).not.toBe(403);
    expect((await post(LISTED)).status).not.toBe(403);
    const rejected = await post(OTHER, "cross-site");
    expect(rejected.status).toBe(403);
    expect(((await rejected.json()) as { error: { code: string } }).error.code).toBe("CSRF_REJECTED");
    expect((await post(OTHER)).status).toBe(403);
    expect((await post("https://own.example")).status).not.toBe(403);
  });

  it("without cors configured a cross-site origin is still rejected", async () => {
    const off = appWith(undefined);
    const res = await off.request("/api/jobs/x/cancel", {
      method: "POST",
      headers: { origin: LISTED, "sec-fetch-site": "cross-site" },
    });
    expect(res.status).toBe(403);
  });
});

describe("csp api origin", () => {
  it("adds the api origin to connect-src and media-src only when configured", () => {
    const off = contentSecurityPolicy({});
    expect(off).not.toContain("api.example");
    const on = contentSecurityPolicy({ apiOrigin: "https://api.example" });
    const directive = (csp: string, name: string): string =>
      csp.split("; ").find((d) => d.startsWith(`${name} `)) ?? "";
    expect(directive(on, "connect-src")).toContain("https://api.example");
    expect(directive(on, "media-src")).toContain("https://api.example");
    expect(directive(on, "script-src")).not.toContain("api.example");
  });
});

describe("cors on local files", () => {
  const dir = mkdtempSync(join(tmpdir(), "akici-files-"));
  mkdirSync(join(dir, "voice"), { recursive: true });
  writeFileSync(join(dir, "voice", "a.mp3"), "abc");
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  function filesApp(cors: readonly string[] | undefined) {
    const repository = new InMemoryJobRepository(systemClock);
    return createApp({
      getContainer: () => ({ repository }) as unknown as Container,
      logger: nullLogger,
      publicBaseUrl: "https://own.example",
      corsAllowedOrigins: cors,
      localFiles: { dir, prefix: "/files" },
    });
  }

  it("lets a listed origin read files without credentials and varies on origin", async () => {
    const res = await filesApp([LISTED]).request("/files/voice/a.mp3", { headers: { origin: LISTED } });
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe(LISTED);
    expect(res.headers.get("access-control-allow-credentials")).toBeNull();
    expect(res.headers.get("vary")?.toLowerCase()).toContain("origin");
  });

  it("gives an unlisted origin no allow-origin header", async () => {
    const res = await filesApp([LISTED]).request("/files/voice/a.mp3", { headers: { origin: OTHER } });
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("sends no cors headers when cors is off", async () => {
    const res = await filesApp(undefined).request("/files/voice/a.mp3", { headers: { origin: LISTED } });
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });
});
