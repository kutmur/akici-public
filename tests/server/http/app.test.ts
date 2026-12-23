import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { getRequestListener } from "@hono/node-server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stubAuth, stubJobStore } from "../../support/stub-auth";
import { tempDir } from "../../support/tmp";
import { systemClock } from "../../../src/server/adapters/clock";
import { nullLogger } from "../../../src/server/adapters/log";
import type { Container } from "../../../src/server/container";
import { contentSecurityPolicy, createApp, sceneFrameCsp } from "../../../src/server/http/app";
import { InMemoryJobRepository } from "../../../src/server/jobs/repository";

let tmp: ReturnType<typeof tempDir>;
beforeEach(() => {
  tmp = tempDir("http-app");
});
afterEach(() => tmp.cleanup());

function stub(over: Record<string, unknown> = {}, owner?: string): { repository: InMemoryJobRepository; c: Container } {
  const repository = new InMemoryJobRepository(systemClock);
  const c = {
    repository,
    orchestrator: {
      cancel: (id: string) => repository.get(id)?.status === "queued",
      queuePosition: () => undefined,
      onQueueChange: () => () => undefined,
    },
    jobStore: stubJobStore(repository, owner ?? null),
    dbHealthy: async () => true,
    ...stubAuth({ signedIn: owner !== undefined }),
    ...over,
  } as unknown as Container;
  return { repository, c };
}

function toReady(repository: InMemoryJobRepository, id: string): void {
  for (const status of ["llm", "validating", "tts", "assembling", "verifying", "ready"] as const) {
    repository.update(id, { status });
  }
}

const appFor = (c: Container, extra: Partial<Parameters<typeof createApp>[0]> = {}) =>
  createApp({ getContainer: () => c, logger: nullLogger, ...extra });

describe("cancel", () => {
  const OWNER = { authorization: "Bearer fake:tester" };
  it("202 for a queued job, 409 when terminal, 404 when unknown", async () => {
    const { repository, c } = stub({}, "tester");
    const app = appFor(c);
    const queued = repository.create({ prompt: "Hello there", language: "en" });
    const done = repository.create({ prompt: "Hello again", language: "en" });
    toReady(repository, done.id);

    const ok = await app.request(`/api/jobs/${queued.id}/cancel`, { method: "POST", headers: OWNER });
    expect(ok.status).toBe(202);
    expect(((await ok.json()) as { job: { id: string } }).job.id).toBe(queued.id);

    const conflict = await app.request(`/api/jobs/${done.id}/cancel`, { method: "POST", headers: OWNER });
    expect(conflict.status).toBe(409);
    expect(((await conflict.json()) as { error: { code: string } }).error.code).toBe("NOT_CANCELLABLE");

    expect((await app.request("/api/jobs/nope/cancel", { method: "POST", headers: OWNER })).status).toBe(404);
    expect((await app.request(`/api/jobs/${queued.id}/cancel`)).status).toBe(405);
  });

  it("DELETE stays an alias returning 204", async () => {
    const { repository, c } = stub({}, "tester");
    const job = repository.create({ prompt: "Hello there", language: "en" });
    const res = await appFor(c).request(`/api/jobs/${job.id}`, { method: "DELETE", headers: OWNER });
    expect(res.status).toBe(204);
  });

  it("a job without an owner: 401 for anonymous, 404 for a signed-in user", async () => {
    const { repository, c } = stub({ ...stubAuth({ signedIn: true }) });
    const job = repository.create({ prompt: "Hello there", language: "en" });
    const app = appFor(c);
    const anon = await app.request(`/api/jobs/${job.id}/cancel`, { method: "POST" });
    expect(anon.status).toBe(401);
    expect(((await anon.json()) as { error: { code: string } }).error.code).toBe("UNAUTHENTICATED");
    expect((await app.request(`/api/jobs/${job.id}`, { method: "DELETE" })).status).toBe(401);
    const user = await app.request(`/api/jobs/${job.id}/cancel`, { method: "POST", headers: OWNER });
    expect(user.status).toBe(404);
  });
});

describe("artifacts", () => {
  it("falls back to the result and legacy manifest URLs when the job is ready", async () => {
    const { repository, c } = stub();
    const job = repository.create({ prompt: "Hello there", language: "en" });
    const app = appFor(c);
    const early = await app.request(`/api/jobs/${job.id}/artifacts`);
    expect(early.status).toBe(409);
    expect(((await early.json()) as { error: { code: string } }).error.code).toBe("NOT_READY");
    toReady(repository, job.id);
    const res = await app.request(`/api/jobs/${job.id}/artifacts`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      explainerUrl: `/api/jobs/${job.id}/result`,
      manifestUrl: "/voice/manifest.json",
    });
    expect((await app.request("/api/jobs/nope/artifacts")).status).toBe(404);
  });

  it("points a non-public stored job at the authenticated same-origin artifact endpoint", async () => {
    const { repository, c } = stub({
      jobStore: {
        get: async () => ({
          status: "ready",
          artifactPrefix: "jobs/abc",
          title: "T",
          slug: "abcdefghijkl",
          visibility: "public",
          moderationStatus: "pending",
          deletedAt: null,
        }),
      },
      storage: { publicUrl: (k: string) => `https://cdn.example/${k}` },
    });
    const job = repository.create({ prompt: "Hello there", language: "en" });
    toReady(repository, job.id);
    const body = await (await appFor(c).request(`/api/jobs/${job.id}/artifacts`)).json();
    expect(body).toEqual({
      explainerUrl: "/api/a/abcdefghijkl/explainer.xml",
      manifestUrl: "/api/a/abcdefghijkl/voice-manifest.json",
      title: "T",
    });
  });

  it("uses storage public URLs when the stored job has an artifact prefix", async () => {
    const { repository, c } = stub({
      jobStore: {
        get: async () => ({
          status: "ready",
          artifactPrefix: "jobs/abc",
          title: "T",
          slug: "abcdefghijkl",
          visibility: "public",
          moderationStatus: "passed",
          deletedAt: null,
        }),
      },
      artifactVisibility: { hasPublicCopy: async () => true },
      storage: { publicUrl: (k: string) => `https://cdn.example/${k}` },
    });
    const job = repository.create({ prompt: "Hello there", language: "en" });
    toReady(repository, job.id);
    const body = await (await appFor(c).request(`/api/jobs/${job.id}/artifacts`)).json();
    expect(body).toEqual({
      explainerUrl: "https://cdn.example/jobs/abc/explainer.xml",
      manifestUrl: "https://cdn.example/jobs/abc/voice-manifest.json",
      title: "T",
    });
  });
});

describe("healthz and security headers", () => {
  it("reports ok, db and version", async () => {
    const { c } = stub();
    const body = (await (await appFor(c).request("/healthz")).json()) as { ok: boolean; db: boolean; version: string };
    expect(body.ok).toBe(true);
    expect(body.db).toBe(true);
    expect(body.version).toMatch(/\d/);
    const down = stub({ dbHealthy: async () => false }).c;
    expect(((await (await appFor(down).request("/healthz")).json()) as { db: boolean }).db).toBe(false);
  });

  it("sets security headers on success and error responses", async () => {
    const app = appFor(stub().c);
    for (const path of ["/healthz", "/api/nope"]) {
      const res = await app.request(path);
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
      expect(res.headers.get("x-frame-options")).toBe("SAMEORIGIN");
      expect(res.headers.get("content-security-policy")).toBe(contentSecurityPolicy({}));
      expect(res.headers.get("permissions-policy")).toBe(
        "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
      );
      expect(res.headers.get("cross-origin-opener-policy")).toBe("same-origin-allow-popups");
      expect(res.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    }
  });

  it("keeps the scene frame CSP and omits CORP on CORS-enabled responses", async () => {
    const app = appFor(stub().c, { corsAllowedOrigins: ["https://app.example.com"] });
    const frame = await app.request("/scene-frame");
    expect(frame.headers.get("content-security-policy")).toBe(sceneFrameCsp());
    const cors = await app.request("/api/nope", { headers: { origin: "https://app.example.com" } });
    expect(cors.headers.get("access-control-allow-origin")).toBe("https://app.example.com");
    expect(cors.headers.get("cross-origin-resource-policy")).toBeNull();
  });
});

describe("static SPA", () => {
  it("serves assets, index.html and falls back for client routes", async () => {
    const dist = join(tmp.dir, "dist");
    mkdirSync(join(dist, "assets"), { recursive: true });
    writeFileSync(join(dist, "index.html"), "<html>spa</html>");
    writeFileSync(join(dist, "studio.html"), "<html>studio</html>");
    writeFileSync(join(dist, "assets", "app-1.js"), "console.log(1)");
    const app = appFor(stub().c, { staticDir: dist });

    const asset = await app.request("/assets/app-1.js");
    expect(asset.status).toBe(200);
    expect(asset.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(asset.headers.get("content-type")).toContain("text/javascript");

    const index = await app.request("/");
    expect(await index.text()).toBe("<html>spa</html>");
    expect(index.headers.get("cache-control")).toBe("no-cache");
    expect(await (await app.request("/some/client/route")).text()).toBe("<html>spa</html>");
    expect(await (await app.request("/studio.html")).text()).toBe("<html>studio</html>");

    expect((await app.request("/missing.js")).status).toBe(404);
    expect((await app.request("/api/nope")).status).toBe(404);
    expect((await app.request("/files/x.mp3")).status).toBe(404);
    expect(await (await app.request("/%2e%2e/secret")).text()).toBe("<html>spa</html>");
  });
});

describe("job responses never carry cost attempts", () => {
  const SECRET = "provider said SECRET-ATTEMPT-MESSAGE";
  const cost = {
    usedFallback: false,
    inputTok: 1,
    outputTok: 1,
    cachedTok: 0,
    thoughtTok: 0,
    costUsd: 0,
    costCr: 0,
    attempts: [{ provider: "gemini", model: "m", ok: false, ms: 1, message: SECRET }],
  };

  it("strips cost from a live job", async () => {
    const { repository, c } = stub({}, "tester");
    const job = repository.create({ prompt: "Hello there", language: "en" });
    (repository.get(job.id) as unknown as { cost: unknown }).cost = cost;
    const res = await appFor(c).request(`/api/jobs/${job.id}`, { headers: { authorization: "Bearer fake:tester" } });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain("SECRET-ATTEMPT-MESSAGE");
    expect(text).not.toContain("attempts");
  });

  it("strips cost from a stored job", async () => {
    const { repository, c } = stub({}, "tester");
    const job = repository.create({ prompt: "Hello there", language: "en" });
    const store = stubJobStore(repository, "tester");
    const withCost = {
      ...(await store.get(job.id)),
      cost,
      status: "ready",
      title: "T",
      deletedAt: null,
    };
    (c as unknown as { repository: unknown }).repository = new InMemoryJobRepository(systemClock);
    (c as unknown as { jobStore: unknown }).jobStore = { get: async () => withCost };
    const res = await appFor(c).request(`/api/jobs/${job.id}`, { headers: { authorization: "Bearer fake:tester" } });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain("SECRET-ATTEMPT-MESSAGE");
    expect(text).not.toContain("attempts");
  });
});

describe("/files CORS", () => {
  const setup = (corsAllowedOrigins?: string[]) => {
    const dir = join(tmp.dir, "storage-cors");
    mkdirSync(join(dir, "voice"), { recursive: true });
    writeFileSync(join(dir, "voice", "x.mp3"), "0123456789");
    return appFor(stub().c, {
      localFiles: { dir, prefix: "/files" },
      ...(corsAllowedOrigins ? { corsAllowedOrigins } : {}),
    });
  };

  it("allows the listed origin without credentials and varies on Origin", async () => {
    const app = setup(["https://app.example.com"]);
    const res = await app.request("/files/voice/x.mp3", { headers: { origin: "https://app.example.com" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe("https://app.example.com");
    expect(res.headers.get("access-control-allow-credentials")).toBeNull();
    expect(res.headers.get("vary")).toContain("Origin");
    const other = await app.request("/files/voice/x.mp3", { headers: { origin: "https://evil.example.com" } });
    expect(other.headers.get("access-control-allow-origin")).toBeNull();
    expect(other.headers.get("vary")).toContain("Origin");
    const none = await app.request("/files/voice/x.mp3");
    expect(none.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("sends no CORS headers when no origins are configured", async () => {
    const app = setup();
    const res = await app.request("/files/voice/x.mp3", { headers: { origin: "https://app.example.com" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
    expect(res.headers.get("vary")).toBeNull();
  });
});

describe("/files", () => {
  it("serves with MIME types and cache rules, rejects traversal and symlink escapes", async () => {
    const dir = join(tmp.dir, "storage");
    mkdirSync(join(dir, "voice"), { recursive: true });
    mkdirSync(join(dir, "jobs", "a"), { recursive: true });
    writeFileSync(join(dir, "voice", "x.mp3"), "0123456789");
    writeFileSync(join(dir, "jobs", "a", "voice-manifest.json"), "{}");
    writeFileSync(join(dir, "jobs", "a", "explainer.xml"), "<a/>");
    writeFileSync(join(tmp.dir, "secret.txt"), "secret");
    symlinkSync(join(tmp.dir, "secret.txt"), join(dir, "link.txt"));
    const app = appFor(stub().c, { localFiles: { dir, prefix: "/files" } });

    const mp3 = await app.request("/files/voice/x.mp3");
    expect(mp3.status).toBe(200);
    expect(mp3.headers.get("content-type")).toBe("audio/mpeg");
    expect(mp3.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(await mp3.text()).toBe("0123456789");

    const range = await app.request("/files/voice/x.mp3", { headers: { range: "bytes=2-4" } });
    expect(range.status).toBe(206);
    expect(await range.text()).toBe("234");

    const head = await app.request("/files/voice/x.mp3", { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe("10");

    const manifest = await app.request("/files/jobs/a/voice-manifest.json");
    expect(manifest.headers.get("content-type")).toBe("application/json");
    expect(manifest.headers.get("cache-control")).toBe("no-store");
    expect((await app.request("/files/jobs/a/explainer.xml")).headers.get("content-type")).toBe("application/xml");

    for (const bad of [
      "/files/../secret.txt",
      "/files/%2e%2e/secret.txt",
      "/files/..%2fsecret.txt",
      "/files/link.txt",
    ]) {
      expect((await app.request(bad)).status, bad).toBe(404);
    }
    expect((await app.request("/files/voice")).status).toBe(404);
    expect((await app.request("/files/voice/x.mp3", { method: "POST" })).status).toBe(404);
  });
});

describe("SSE over a real socket", () => {
  let server: Server | undefined;
  afterEach(async () => {
    server?.closeAllConnections();
    await new Promise((r) => server?.close(r));
  });

  it("sends ': keep-alive' comments and closes at the terminal state", async () => {
    const { repository, c } = stub();
    const job = repository.create({ prompt: "Hello there", language: "en" });
    server = createServer(getRequestListener(appFor(c, { sse: { keepAliveMs: 50 } }).fetch));
    await new Promise<void>((r) => server?.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;

    const res = await fetch(`http://127.0.0.1:${port}/api/jobs/${job.id}/events`);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    expect(res.headers.get("cache-control")).toBe("no-cache");
    expect(res.headers.get("x-accel-buffering")).toBe("no");
    expect(res.headers.get("content-encoding")).toBeNull();
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let text = "";
    while (!text.includes(": keep-alive")) {
      const { done, value } = await reader.read();
      if (done) throw new Error("stream ended early");
      text += dec.decode(value);
    }
    expect(text).toContain(": connected");
    expect(text).toContain("event: job");

    toReady(repository, job.id);
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      text += dec.decode(value);
    }
    expect(text).toContain('"status":"ready"');
  });
});
