import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { getRequestListener } from "@hono/node-server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { nullLogger } from "../../../src/server/adapters/log";
import type { Container } from "../../../src/server/container";
import { stubAuth, stubJobStore } from "../../support/stub-auth";
import { createApp, type AppDeps } from "../../../src/server/http/app";
import { InMemoryJobRepository } from "../../../src/server/jobs/repository";

const INPUT = { prompt: "Hello there", language: "en" } as const;
const HSTS = "max-age=31536000; includeSubDomains";

function stub(): { repository: InMemoryJobRepository; c: Container } {
  const repository = new InMemoryJobRepository();
  const c = {
    repository,
    orchestrator: { cancel: () => false },
    jobStore: stubJobStore(repository),
    dbHealthy: async () => true,
    ...stubAuth(),
  } as unknown as Container;
  return { repository, c };
}

function running(repository: InMemoryJobRepository): string {
  const job = repository.create(INPUT);
  repository.update(job.id, { status: "llm" });
  return job.id;
}

const appFor = (c: Container, extra: Partial<AppDeps> = {}) =>
  createApp({ getContainer: () => c, logger: nullLogger, ...extra });

const opened: Response[] = [];
let server: Server | undefined;
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(opened.splice(0).map((r) => r.body?.cancel().catch(() => {})));
  server?.closeAllConnections();
  await new Promise((r) => (server ? server.close(r) : r(undefined)));
  server = undefined;
});

async function errorCode(res: Response): Promise<string> {
  return ((await res.json()) as { error: { code: string } }).error.code;
}

describe("SSE global connection cap (in-process)", () => {
  it("answers 429 RATE_LIMITED past the cap and frees the slot when a stream closes", async () => {
    const { repository, c } = stub();
    const id = running(repository);
    const app = appFor(c, { sse: { keepAliveMs: 1000, maxConnections: 2 } });
    const open = async () => {
      const res = await app.request(`/api/jobs/${id}/events`);
      if (res.status === 200) opened.push(res);
      return res;
    };

    const first = await open();
    const second = await open();
    expect([first.status, second.status]).toEqual([200, 200]);

    const third = await open();
    expect(third.status).toBe(429);
    expect(await errorCode(third)).toBe("RATE_LIMITED");

    await first.body!.cancel();
    const fourth = await open();
    expect(fourth.status).toBe(200);
    expect((await open()).status).toBe(429);
  });

  it("frees the slot when the job reaches a terminal state", async () => {
    const { repository, c } = stub();
    const id = running(repository);
    const app = appFor(c, { sse: { keepAliveMs: 1000, maxConnections: 1 } });
    const first = await app.request(`/api/jobs/${id}/events`);
    expect(first.status).toBe(200);
    opened.push(first);
    expect((await app.request(`/api/jobs/${id}/events`)).status).toBe(429);

    for (const status of ["validating", "tts", "assembling", "verifying", "ready"] as const) {
      repository.update(id, { status });
    }
    expect((await app.request(`/api/jobs/${id}/events`)).status).toBe(200);
  });

  it("frees the slot when the request is aborted", async () => {
    const { repository, c } = stub();
    const id = running(repository);
    const app = appFor(c, { sse: { keepAliveMs: 1000, maxConnections: 1 } });
    const abort = new AbortController();
    const first = await app.request(`/api/jobs/${id}/events`, { signal: abort.signal });
    expect(first.status).toBe(200);
    abort.abort();
    const second = await app.request(`/api/jobs/${id}/events`);
    expect(second.status).toBe(200);
    opened.push(second);
  });

  it("a terminal job served from memory never keeps a slot", async () => {
    const { repository, c } = stub();
    const id = running(repository);
    for (const status of ["validating", "tts", "assembling", "verifying", "ready"] as const) {
      repository.update(id, { status });
    }
    const app = appFor(c, { sse: { keepAliveMs: 1000, maxConnections: 1 } });
    for (let i = 0; i < 3; i++) {
      const res = await app.request(`/api/jobs/${id}/events`);
      expect(res.status).toBe(200);
      await res.text();
    }
  });

  it("does not apply the per-IP cap without a socket address", async () => {
    const { repository, c } = stub();
    const id = running(repository);
    const app = appFor(c, { sse: { keepAliveMs: 1000, maxConnections: 5, maxPerIp: 1 } });
    for (let i = 0; i < 3; i++) {
      const res = await app.request(`/api/jobs/${id}/events`, { headers: { "x-forwarded-for": "1.1.1.1" } });
      expect(res.status).toBe(200);
      opened.push(res);
    }
  });
});

describe("SSE per-IP cap over a real socket", () => {
  async function listen(app: ReturnType<typeof createApp>): Promise<string> {
    server = createServer(getRequestListener(app.fetch));
    await new Promise<void>((r) => server?.listen(0, "127.0.0.1", r));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }
  const events = async (base: string, id: string, ip: string): Promise<Response & { text429?: string }> => {
    const res: Response & { text429?: string } = await fetch(`${base}/api/jobs/${id}/events`, {
      headers: { "x-forwarded-for": ip },
    });
    if (res.status === 200) opened.push(res);
    else res.text429 = await res.text();
    return res;
  };

  it("with TRUST_PROXY=1 counts each forwarded client separately and frees a slot on close", async () => {
    vi.stubEnv("TRUST_PROXY", "1");
    const { repository, c } = stub();
    const id = running(repository);
    const base = await listen(appFor(c, { sse: { keepAliveMs: 1000, maxConnections: 10, maxPerIp: 1 } }));

    const a1 = await events(base, id, "10.0.0.1");
    expect(a1.status).toBe(200);
    const a2 = await events(base, id, "10.0.0.1");
    expect(a2.status).toBe(429);
    expect(a2.text429).toContain("RATE_LIMITED");
    expect((await events(base, id, "10.0.0.2")).status).toBe(200);

    await a1.body!.cancel();
    let freed = 0;
    for (let i = 0; i < 100 && freed !== 200; i++) {
      freed = (await events(base, id, "10.0.0.1")).status;
      if (freed !== 200) await new Promise((r) => setTimeout(r, 20));
    }
    expect(freed).toBe(200);
  });

  it("uses the X-Forwarded-For entry our proxy appended (the last one) and ignores the spoofable prefix", async () => {
    vi.stubEnv("TRUST_PROXY", "1");
    const { repository, c } = stub();
    const id = running(repository);
    const base = await listen(appFor(c, { sse: { keepAliveMs: 1000, maxConnections: 10, maxPerIp: 1 } }));
    expect((await events(base, id, "192.168.0.9, 10.0.0.1")).status).toBe(200);
    expect((await events(base, id, "172.16.0.1, 10.0.0.1")).status).toBe(429);
    expect((await events(base, id, "192.168.0.9, 10.0.0.3")).status).toBe(200);
  });

  it("without TRUST_PROXY ignores X-Forwarded-For and counts the socket address", async () => {
    vi.stubEnv("TRUST_PROXY", "");
    const { repository, c } = stub();
    const id = running(repository);
    const base = await listen(appFor(c, { sse: { keepAliveMs: 1000, maxConnections: 10, maxPerIp: 1 } }));
    expect((await events(base, id, "10.0.0.1")).status).toBe(200);
    expect((await events(base, id, "10.0.0.2")).status).toBe(429);
  });

  it("the global cap holds across different clients", async () => {
    vi.stubEnv("TRUST_PROXY", "1");
    const { repository, c } = stub();
    const id = running(repository);
    const base = await listen(appFor(c, { sse: { keepAliveMs: 1000, maxConnections: 2, maxPerIp: 5 } }));
    expect((await events(base, id, "10.0.0.1")).status).toBe(200);
    expect((await events(base, id, "10.0.0.2")).status).toBe(200);
    expect((await events(base, id, "10.0.0.3")).status).toBe(429);
  });
});

describe("Strict-Transport-Security", () => {
  const hsts = async (app: ReturnType<typeof createApp>) =>
    (await app.request("/healthz")).headers.get("strict-transport-security");

  it("is sent when createApp({ hsts: true })", async () => {
    expect(await hsts(appFor(stub().c, { hsts: true }))).toBe(HSTS);
  });

  it("is not sent when createApp({ hsts: false }), even in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(await hsts(appFor(stub().c, { hsts: false }))).toBeNull();
  });

  it("defaults to on in production only", async () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(await hsts(appFor(stub().c))).toBe(HSTS);
    for (const env of ["development", "test", ""]) {
      vi.stubEnv("NODE_ENV", env);
      expect(await hsts(appFor(stub().c)), env).toBeNull();
    }
  });

  it("is also sent on error responses", async () => {
    const res = await appFor(stub().c, { hsts: true }).request("/api/jobs");
    expect(res.status).toBe(405);
    expect(res.headers.get("strict-transport-security")).toBe(HSTS);
  });
});

describe("collection and method routing", () => {
  it("answers 405 METHOD_NOT_ALLOWED to every method but POST on /api/jobs", async () => {
    const app = appFor(stub().c);
    for (const method of ["GET", "PUT", "PATCH", "DELETE"]) {
      const res = await app.request("/api/jobs", { method });
      expect(res.status, method).toBe(405);
      expect(await errorCode(res)).toBe("METHOD_NOT_ALLOWED");
    }
  });

  it("does not reveal other users' jobs through the collection", async () => {
    const { repository, c } = stub();
    repository.create({ prompt: "private prompt text", language: "en" });
    const res = await appFor(c).request("/api/jobs");
    expect(res.status).toBe(405);
    expect(await res.text()).not.toContain("private prompt text");
  });

  it("answers 405 on the other API resources for wrong methods", async () => {
    const { repository, c } = stub();
    const job = repository.create(INPUT);
    const app = appFor(c);
    for (const [path, method] of [
      [`/api/jobs/${job.id}/events`, "POST"],
      [`/api/jobs/${job.id}/result`, "POST"],
      [`/api/jobs/${job.id}/artifacts`, "DELETE"],
      [`/api/jobs/${job.id}/cancel`, "GET"],
      ["/api/anlatimlar", "DELETE"],
    ] as const) {
      expect((await app.request(path, { method })).status, `${method} ${path}`).toBe(405);
    }
  });
});
