import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { StoragePort } from "../../../src/core/ports/storage";
import { createTestDb } from "../../../src/server/db/testing";
import type { ExplainerMeta } from "../../../src/core/ports";
import { FsArtifactStore } from "../../../src/server/adapters/fs/artifact-store";
import { createApiHandler } from "../../../src/server/http/router";
import { nullLogger } from "../../../src/server/adapters/log";
import type { Container } from "../../../src/server/container";
import { fakeContainer, sandbox, settled, type Sandbox } from "./helpers";

const SECRET = "sk-test-SECRET-KEY-98765";
const input = { prompt: "Güneş Sistemi", language: "tr" } as const;
let sb: Sandbox;
beforeEach(() => {
  sb = sandbox();
});
afterEach(() => sb.cleanup());

async function until(pred: () => boolean): Promise<void> {
  for (let i = 0; i < 400 && !pred(); i++) await new Promise((r) => setTimeout(r, 10));
}

const env = { EVREN_API_KEY: SECRET };
const traceOf = (id: string) =>
  readFileSync(join(sb.outDir, id, "trace.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as Record<string, unknown>);

function meta(id: string, createdAt: number): ExplainerMeta {
  return { id, title: `T ${id}`, prompt: "p", language: "auto", createdAt, readyAt: createdAt + 5, durationS: 12.5 };
}

describe("ready persistence", () => {
  it("stores title, duration, cost and the artifact prefix on ready", async () => {
    const c = await fakeContainer(sb, env);
    const job = c.orchestrator.submit(input);
    const done = await settled(c, job.id);
    expect(done.status).toBe("ready");
    await c.orchestrator.drain();
    const row = await c.jobStore.get(job.id);
    expect(row).toMatchObject({
      id: job.id,
      status: "ready",
      title: "Güneş Sistemi Nasıl Çalışır?",
      artifactPrefix: `jobs/${job.id}`,
      input: { prompt: "Güneş Sistemi", language: "tr" },
    });
    expect(row?.durationS).toBeGreaterThan(0);
    expect(row?.cost).toBeDefined();
    expect(existsSync(join(sb.outDir, job.id, "meta.json"))).toBe(false);
  });

  it.each(["llm", "validating", "tts", "verifying"])("is never ready in the store when %s fails", async (stage) => {
    const c = await fakeContainer(sb, { ...env, FAKE_FAIL_STAGE: stage });
    const done = await settled(c, c.orchestrator.submit(input).id);
    expect(done.status).toBe("failed");
    await c.orchestrator.drain();
    expect(await c.jobStore.listReady({ limit: 10 })).toEqual([]);
    expect((await c.jobStore.get(done.id))?.artifactPrefix).toBeUndefined();
  });

  it("fails with PUBLISH_FAILED instead of becoming ready when the upload fails", async () => {
    const base = await fakeContainer(sb, env);
    const storage: StoragePort = {
      ...base.storage,
      put: async () => {
        throw new Error("bucket unreachable");
      },
      exists: async () => false,
      deletePrefix: async () => 0,
    } as StoragePort;
    const c = await fakeContainer(sb, env, { storage });
    const done = await settled(c, c.orchestrator.submit(input).id);
    expect(done.status).toBe("failed");
    expect(done.result).toBeUndefined();
    expect(done.error).toMatchObject({ stage: "verifying", code: "PUBLISH_FAILED" });
    expect(traceOf(done.id).find((l) => l.msg === "job.failed")).toMatchObject({ code: "PUBLISH_FAILED" });
    await c.orchestrator.drain();
    expect((await c.jobStore.get(done.id))?.artifactPrefix).toBeUndefined();
  });
});

describe("FsArtifactStore meta", () => {
  it("lists ready explainers newest first and skips partial or invalid dirs", async () => {
    const store = new FsArtifactStore(sb.outDir);
    for (const [id, t] of [
      ["old", 100],
      ["new", 300],
      ["mid", 200],
    ] as const) {
      await store.writeExplainer(id, "<x/>");
      await store.writeMeta(id, meta(id, t));
    }
    await store.writeMeta("no-xml", meta("no-xml", 999));
    await store.writeExplainer("no-meta", "<x/>");
    await store.writeExplainer("bad-json", "<x/>");
    writeFileSync(join(sb.outDir, "bad-json", "meta.json"), "{nope");
    await store.writeExplainer("bad-shape", "<x/>");
    writeFileSync(join(sb.outDir, "bad-shape", "meta.json"), JSON.stringify({ id: "bad-shape", title: 3 }));
    await store.writeExplainer("wrong-id", "<x/>");
    writeFileSync(join(sb.outDir, "wrong-id", "meta.json"), JSON.stringify(meta("other", 1)));
    mkdirSync(join(sb.outDir, ".hidden"));

    expect((await store.listReady()).map((m) => m.id)).toEqual(["new", "mid", "old"]);
    expect(await store.readMeta("bad-json")).toBeUndefined();
    expect(await store.readMeta("nope")).toBeUndefined();
    expect(await store.readMeta("old")).toEqual(meta("old", 100));
  });

  it("lists nothing when the root does not exist", async () => {
    expect(await new FsArtifactStore(join(sb.dir, "missing")).listReady()).toEqual([]);
  });
});

describe("trace.jsonl", () => {
  it("records submit, every stage start/end with durationMs, and job.ready", async () => {
    const c = await fakeContainer(sb, env);
    const job = c.orchestrator.submit(input);
    await settled(c, job.id);
    const lines = traceOf(job.id);
    for (const l of lines)
      expect(l).toMatchObject({ jobId: job.id, level: expect.any(String), ts: expect.any(String) });
    expect(lines[0]).toMatchObject({ msg: "job.submitted", promptLength: 13, language: "tr" });
    const stages = ["llm", "validating", "tts", "assembling", "verifying"];
    for (const s of stages) {
      expect(lines.find((l) => l.msg === "stage.start" && l.stage === s)).toBeDefined();
      expect(lines.find((l) => l.msg === "stage.end" && l.stage === s)?.durationMs).toEqual(expect.any(Number));
    }
    expect(lines.at(-1)).toMatchObject({
      msg: "job.ready",
      durationS: expect.any(Number),
      totalMs: expect.any(Number),
    });

    expect(lines.filter((l) => l.msg === "progress" && l.stage === "tts").length).toBeLessThanOrEqual(1);
  });

  it("records the full problems list on failure", async () => {
    const c = await fakeContainer(sb, { ...env, FAKE_FAIL_STAGE: "verifying" });
    const job = c.orchestrator.submit(input);
    await settled(c, job.id);
    const failed = traceOf(job.id).find((l) => l.msg === "job.failed")!;
    expect(failed).toMatchObject({ stage: "verifying", code: expect.any(String) });
    expect(Array.isArray(failed.problems)).toBe(true);
  });

  it("keeps all problems beyond the first three and never leaks secrets", async () => {
    const c = await fakeContainer(sb, env);
    const { ReadinessError } = await import("../../../src/core/errors");
    const problems = Array.from({ length: 6 }, (_, i) => `problem ${i} api_key=${SECRET}`);
    const orig = (c.orchestrator as unknown as { deps: { stages: { verify: { run: unknown } } } }).deps.stages.verify;
    orig.run = async () => {
      throw new ReadinessError("not ready", problems);
    };
    const job = c.orchestrator.submit(input);
    const done = await settled(c, job.id);
    const failed = traceOf(job.id).find((l) => l.msg === "job.failed")!;
    expect(failed.problems).toHaveLength(6);
    const raw = readFileSync(join(sb.outDir, job.id, "trace.jsonl"), "utf8");
    expect(raw).not.toContain(SECRET);
    expect(JSON.stringify(done)).not.toContain(SECRET);
  });

  it("traces a cancelled queued job", async () => {
    const c = await fakeContainer(sb, env, { maxConcurrent: 1 });
    c.orchestrator.submit(input);
    const queued = c.orchestrator.submit(input);
    expect(c.orchestrator.cancel(queued.id)).toBe(true);
    await until(() => {
      try {
        return traceOf(queued.id).some((l) => l.msg === "job.failed");
      } catch {
        return false;
      }
    });
    expect(traceOf(queued.id).at(-1)).toMatchObject({ msg: "job.failed", code: "cancelled" });
  });

  it("does not fail the job when the trace cannot be written", async () => {
    const c = await fakeContainer(sb, env);
    const job = c.orchestrator.submit(input);

    rmSync(join(sb.outDir, job.id, "trace.jsonl"), { force: true });
    mkdirSync(join(sb.outDir, job.id, "trace.jsonl"));
    expect((await settled(c, job.id)).status).toBe("ready");
  });
});

describe("restart and HTTP", () => {
  let server: Server;
  let base = "";
  afterEach(async () => {
    server?.closeAllConnections();
    await new Promise((r) => server?.close(r));
  });
  async function serve(c: Container) {
    const handler = createApiHandler({ getContainer: () => c, logger: nullLogger });
    server = createServer((req, res) => handler(req, res, () => res.writeHead(404).end()));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  it("a new container on the same outDir serves the list, job and result", async () => {
    const db = await createTestDb();
    try {
      const first = await fakeContainer(sb, env, { db });
      const passed = { quotaKind: "system", moderationStatus: "passed" } as const;
      const a = await settled(first, first.orchestrator.submit(input, passed).id);
      const failedC = await fakeContainer(sb, { ...env, FAKE_FAIL_STAGE: "llm" }, { db });
      await settled(failedC, failedC.orchestrator.submit(input).id);
      await Promise.all([first.orchestrator.drain(), failedC.orchestrator.drain()]);

      const second = await fakeContainer(sb, env, { db });
      await restartChecks(second, a);
    } finally {
      await db.close();
    }
  });

  async function restartChecks(second: Container, a: { id: string; createdAt: number }) {
    await serve(second);
    const list = await (await fetch(`${base}/api/anlatimlar`)).json();
    const slug = (await second.jobStore.get(a.id))?.slug;
    expect(slug).toMatch(/^[A-Za-z0-9]{12}$/);
    expect(list.anlatimlar).toEqual([
      { slug, title: "Güneş Sistemi Nasıl Çalışır?", createdAt: a.createdAt, durationS: expect.any(Number) },
    ]);
    const jobRes = await (await fetch(`${base}/api/jobs/${a.id}`)).json();
    expect(jobRes.job).toEqual({
      id: a.id,
      input: { prompt: "Güneş Sistemi", language: "tr" },
      status: "ready",
      createdAt: a.createdAt,
      updatedAt: expect.any(Number),
      result: { name: "Güneş Sistemi Nasıl Çalışır?" },
      slug: expect.any(String),
    });
    const result = await fetch(`${base}/api/jobs/${a.id}/result`);
    expect(result.status).toBe(200);
    expect(await result.text()).toContain("data-composition-id");
    const ev = await fetch(`${base}/api/jobs/${a.id}/events`);
    expect(await ev.text()).toContain('"status":"ready"');
  }

  it("404s for unknown ids, failed jobs and traversal attempts", async () => {
    const c = await fakeContainer(sb, { ...env, FAKE_FAIL_STAGE: "tts" });
    const done = await settled(c, c.orchestrator.submit(input).id);
    await serve(await fakeContainer(sb, env));
    for (const id of ["nope", done.id, "..", "%2e%2e", "..%2Fx", "a%2Fb"]) {
      expect((await fetch(`${base}/api/jobs/${id}`)).status).toBe(404);
      expect((await fetch(`${base}/api/jobs/${id}/result`)).status).toBe(404);
    }
    expect((await fetch(`${base}/api/anlatimlar`, { method: "POST" })).status).toBe(405);
  });

  it("never exposes the API key", async () => {
    const c = await fakeContainer(sb, env);
    const job = c.orchestrator.submit(input);
    await settled(c, job.id);
    await serve(c);
    for (const p of ["/api/anlatimlar", `/api/jobs/${job.id}`, `/api/jobs/${job.id}/result`, "/api/jobs"]) {
      expect(await (await fetch(base + p)).text()).not.toContain(SECRET);
    }
    expect(readFileSync(join(sb.outDir, job.id, "trace.jsonl"), "utf8")).not.toContain(SECRET);
  });
});
