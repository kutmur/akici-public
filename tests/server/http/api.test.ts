import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tempDir } from "../../support/tmp";
import { ConfigError } from "../../../src/core/errors";
import type { Job } from "../../../src/core/ports";
import { systemClock } from "../../../src/server/adapters/clock";
import { nullLogger } from "../../../src/server/adapters/log";
import { createContainer, type Container } from "../../../src/server/container";
import { InMemoryJobRepository } from "../../../src/server/jobs/repository";
import { createApiHandler } from "../../../src/server/http/router";
import { createTestDb } from "../../../src/server/db/testing";
import { closingWith, seedTestUser, withDefaultTestHeaders } from "../pipeline/helpers";
import { stubAuth, stubJobStore } from "../../support/stub-auth";
import { QueueFullError } from "../../../src/server/pipeline/errors";

const SECRET = "sk-test-SECRET-KEY-12345";
let server: Server;
let base = "";
let dir = "";
let tmp: ReturnType<typeof tempDir>;

async function start(getContainer: () => Container, pingIntervalMs?: number): Promise<void> {
  const handler = withDefaultTestHeaders(createApiHandler({ getContainer, logger: nullLogger, pingIntervalMs }));
  server = createServer((req, res) => handler(req, res, () => res.writeHead(404).end("next")));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const made: Array<Pick<Container, "close">> = [];
async function real(failStage?: string): Promise<Container> {
  const db = await createTestDb();
  const c = await createContainer(
    {
      FAKE_VENDORS: "1",
      PGLITE_MEMORY: "1",
      DATA_DIR: dir,
      QUOTA_DAILY: "1000",
      EVREN_API_KEY: SECRET,
      AKICI_PROMPT_CACHE: "0",
      ...(failStage ? { FAKE_FAIL_STAGE: failStage } : {}),
    },
    { outDir: dir, voiceDir: dir, fakeDelayScale: 0, logger: nullLogger, db },
  );
  made.push(closingWith(c, db));
  await seedTestUser(c.users, c.auth.termsVersion);
  return c;
}

const post = (body: unknown, raw = false) =>
  fetch(`${base}/api/jobs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: raw ? (body as string) : JSON.stringify(body),
  });

async function events(id: string): Promise<{ event: string; data: { job: Job } }[]> {
  const text = await (await fetch(`${base}/api/jobs/${id}/events`)).text();
  return text
    .split("\n\n")
    .filter((b) => b.includes("event: "))
    .map((b) => {
      const ev = /event: (.*)/.exec(b)![1];
      return { event: ev, data: JSON.parse(/data: (.*)/.exec(b)![1]) };
    });
}

async function waitStatus(id: string, status: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    const { job } = await (await fetch(`${base}/api/jobs/${id}`)).json();
    if (job.status === status) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("timeout waiting for " + status);
}

beforeEach(() => {
  tmp = tempDir("api");
  dir = tmp.dir;
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  await Promise.all(made.splice(0).map((c) => c.close()));
  tmp.cleanup();
});

describe("jobs API (fake container)", () => {
  it("creates, lists, gets, and serves the result", async () => {
    const c = await real();
    await start(() => c);
    const res = await post({ prompt: "  Fotosentez nasıl çalışır?  ", language: "tr" });
    expect(res.status).toBe(202);
    const { job } = await res.json();
    expect(job.input).toEqual({ prompt: "Fotosentez nasıl çalışır?", language: "tr" });

    const early = await fetch(`${base}/api/jobs/${job.id}/result`);
    if (early.status === 409) expect((await early.json()).error.code).toBe("NOT_READY");

    await waitStatus(job.id, "ready");

    expect((await fetch(`${base}/api/jobs`)).status).toBe(405);
    const xmlRes = await fetch(`${base}/api/jobs/${job.id}/result`);
    expect(xmlRes.status).toBe(200);
    expect(xmlRes.headers.get("content-type")).toBe("application/xml; charset=utf-8");
    expect(await xmlRes.text()).toContain("<");
    const one = JSON.stringify(await (await fetch(`${base}/api/jobs/${job.id}`)).json());
    expect(one).toContain('"result":{"name"');
    expect(one).not.toContain("explainerPath");
    expect(one).not.toContain(SECRET);
  });

  it("defaults language and validates input", async () => {
    const c = await real();
    await start(() => c);
    expect((await (await post({ prompt: "Hello there" })).json()).job.input.language).toBe("auto");
    for (const bad of [{ prompt: "ab" }, { prompt: "x".repeat(2001) }, { prompt: "okay", language: "de" }, {}]) {
      const r = await post(bad);
      expect(r.status).toBe(400);
      const e = (await r.json()).error;
      expect(e.code).toBe("INVALID_INPUT");
      expect(e.issues.length).toBeGreaterThan(0);
    }
    expect((await post("{nope", true)).status).toBe(400);
    expect((await post(JSON.stringify({ prompt: "x".repeat(20_000) }), true)).status).toBe(413);
  });

  it("404/405 handling", async () => {
    const c = await real();
    await start(() => c);
    expect((await fetch(`${base}/api/jobs/nope`)).status).toBe(404);
    expect((await fetch(`${base}/api/jobs/..%2F..`)).status).toBe(404);
    expect((await fetch(`${base}/api/jobs/..%2F../result`)).status).toBe(404);
    expect((await fetch(`${base}/api/jobs/nope/events`)).status).toBe(404);
    expect((await fetch(`${base}/api/jobs/nope`, { method: "DELETE" })).status).toBe(404);
    expect((await fetch(`${base}/api/other`)).status).toBe(404);
    expect((await fetch(`${base}/api/jobs`, { method: "PUT" })).status).toBe(405);
    expect((await fetch(`${base}/other`)).status).toBe(404);
  });

  it("streams SSE snapshots and ends at ready", async () => {
    const c = await real();
    await start(() => c);
    const { job } = await (await post({ prompt: "Photosynthesis", language: "en" })).json();
    const res = await fetch(`${base}/api/jobs/${job.id}/events`);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    expect(res.headers.get("x-accel-buffering")).toBe("no");
    const evs = await events(job.id);
    expect(evs.length).toBeGreaterThan(0);
    expect(evs.every((e) => e.event === "job")).toBe(true);
    expect(evs.at(-1)!.data.job.status).toBe("ready");
    expect(JSON.stringify(evs)).not.toContain("explainerPath");
  });

  it("SSE ends with failed + error for a failing job", async () => {
    const c = await real("tts");
    await start(() => c);
    const { job } = await (await post({ prompt: "Photosynthesis", language: "en" })).json();
    const last = (await events(job.id)).at(-1)!.data.job;
    expect(last.status).toBe("failed");
    expect(last.error?.stage).toBe("tts");
    expect((await fetch(`${base}/api/jobs/${job.id}/result`)).status).toBe(409);
    expect((await fetch(`${base}/api/jobs/${job.id}`, { method: "DELETE" })).status).toBe(204);
  });

  it("FAKE_FAIL_STAGE=tts fails even when every line is already in the voice cache", async () => {
    const prompt = { prompt: "Photosynthesis", language: "en" };
    const ok = await real();
    await start(() => ok);
    const first = (await (await post(prompt)).json()).job;
    expect((await events(first.id)).at(-1)!.data.job.status).toBe("ready");
    await new Promise((r) => server.close(r));

    const failing = await real("tts");
    await start(() => failing);
    const second = (await (await post(prompt)).json()).job;
    const last = (await events(second.id)).at(-1)!.data.job;
    expect(last.status).toBe("failed");
    expect(last.error?.stage).toBe("tts");
  });

  it("SSE client disconnect unsubscribes from the repository and stops writes", async () => {
    const repository = new InMemoryJobRepository(systemClock);
    let active = 0;
    const subscribe = repository.subscribe.bind(repository);
    repository.subscribe = (id, fn) => {
      active++;
      const off = subscribe(id, fn);
      let done = false;
      return () => {
        if (!done) active--;
        done = true;
        off();
      };
    };
    const job = repository.create({ prompt: "Hello there", language: "en" });
    await start(
      () =>
        ({
          repository,
          logger: nullLogger,
          jobStore: stubJobStore(repository),
          orchestrator: { queuePosition: () => undefined, onQueueChange: () => () => undefined },
          ...stubAuth(),
        }) as unknown as Container,
      20,
    );

    const ctl = new AbortController();
    const res = await fetch(`${base}/api/jobs/${job.id}/events`, { signal: ctl.signal });
    const reader = res.body!.getReader();
    await reader.read();
    await vi.waitFor(() => expect(active).toBe(1));

    ctl.abort();
    await reader.read().catch(() => undefined);
    await vi.waitFor(() => expect(active).toBe(0));
  });
});

describe("jobs API (stub container)", () => {
  it("429 when queue is full", async () => {
    const stub = {
      orchestrator: {
        hasActiveJob: () => false,
        submit: () => {
          throw new QueueFullError();
        },
      },
      repository: { list: () => [] },
      ledger: { get: async () => 5, debit: async () => 4, refund: async () => 5 },
      cache: { enabled: false, charge: 1 },
      spend: {
        remaining: async () => ({ usd: 1, cr: null, day: "2026-01-01" }),
        reserve: async () => {},
        release: async () => {},
      },
      systemLlmConfigured: true,
      llmCatalog: { gemini: null, evren: [], evrenAvailable: false },
      limits: { jobCostReserveUsd: 0.05 },
      logger: nullLogger,
      ...stubAuth({ signedIn: true }),
    } as unknown as Container;
    await start(() => stub);
    const r = await post({ prompt: "Hello there" });
    expect(r.status).toBe(429);
    expect((await r.json()).error.code).toBe("QUEUE_FULL");
  });

  it("503 CONFIG_ERROR without leaking values", async () => {
    await start(() => {
      throw new ConfigError("Missing or invalid environment variables: EVREN_API_KEY.");
    });
    const r = await fetch(`${base}/api/me`);
    expect(r.status).toBe(503);
    const e = (await r.json()).error;
    expect(e.code).toBe("CONFIG_ERROR");
    expect(e.message).toBe("The service is temporarily unavailable.");
    expect(JSON.stringify(e)).not.toContain("EVREN_API_KEY");
  });

  it("500 hides internals", async () => {
    await start(() => {
      throw new Error(`boom ${SECRET} at /home/x/stack`);
    });
    const r = await fetch(`${base}/api/me`);
    expect(r.status).toBe(500);
    expect(await r.json()).toEqual({ error: { code: "internal_error", message: "An unexpected error occurred." } });
  });
});
