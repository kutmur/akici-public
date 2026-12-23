import { readdirSync, readFileSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { CostRecorder, Job, JobCost, JobRuntime, LlmClient, LlmRequest, LlmResult } from "../../../src/core/ports";
import { createLogger } from "../../../src/server/adapters/log";
import type { Container, ContainerOverrides } from "../../../src/server/container";
import { createApiHandler } from "../../../src/server/http/router";
import { fakeContainer, sandbox, settled, testHeaders, withTestAuth, type Sandbox } from "../pipeline/helpers";

export type LlmFactory = (runtime: JobRuntime, cost: CostRecorder) => LlmClient;

export interface ApiBody {
  job?: Job;
  balance?: number;
  capacityLeft?: boolean;
  error?: { code: string; message: string };
}

export interface Harness {
  sb: Sandbox;
  c: Container;
  base: string;

  logs: string[];

  bodies: string[];
  post(body: unknown, headers?: Record<string, string>): Promise<{ status: number; json: ApiBody }>;

  get(path: string, headers?: Record<string, string>): Promise<{ status: number; text: string }>;

  finish(id: string): Promise<Job>;
  close(): Promise<void>;
}

export const PROMPT = { prompt: "Fotosentez nasil calisir?", language: "tr" } as const;

export async function startHarness(
  env: Record<string, string> = {},
  overrides: (base: Container) => ContainerOverrides = () => ({}),
): Promise<Harness> {
  const sb = sandbox();
  const logs: string[] = [];
  const bodies: string[] = [];
  const logger = createLogger({ sink: (l) => logs.push(l) });
  const baseEnv = { AKICI_PROMPT_CACHE: "0", ...env };
  const base = await fakeContainer(sb, baseEnv, { logger });
  const c = await fakeContainer(sb, baseEnv, { logger, ...overrides(base) });
  const handler = createApiHandler({ getContainer: () => c, logger });
  const server: Server = createServer((req, res) => handler(req, res, () => res.writeHead(404).end()));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const get = async (path: string, headers?: Record<string, string>) => {
    const res = await fetch(url + path, withTestAuth({ headers }));
    const text = await res.text();
    bodies.push(text);
    return { status: res.status, text };
  };
  return {
    sb,
    c,
    base: url,
    logs,
    bodies,
    get,
    async post(body, headers) {
      const res = await fetch(`${url}/api/jobs`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...testHeaders(),
          ...headers,
        },
        body: JSON.stringify(body),
      });
      const text = await res.text();
      bodies.push(text);
      return { status: res.status, json: JSON.parse(text) as ApiBody };
    },
    finish: (id) => settled(c, id),
    async close() {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
      await sb.cleanup();
    },
  };
}

export function readTree(dir: string, rel = ""): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of readdirSync(join(dir, rel))) {
    const r = rel ? `${rel}/${name}` : name;
    if (statSync(join(dir, r)).isDirectory()) Object.assign(out, readTree(dir, r));
    else out[r] = readFileSync(join(dir, r), "latin1");
  }
  return out;
}

export function traceLines(h: Harness, id: string): Array<Record<string, unknown>> {
  return readFileSync(join(h.sb.outDir, id, "trace.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

export function costOf(h: Harness, id: string): JobCost {
  const line = traceLines(h, id).find((l) => l.msg === "job.cost");
  if (!line) throw new Error("no job.cost line in the trace");
  const { ts: _ts, jobId: _j, level: _l, msg: _m, ...cost } = line;
  return cost as unknown as JobCost;
}

export async function until(pred: () => boolean | Promise<boolean>, what: string): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (await pred()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`timeout waiting for ${what}`);
}

export class Gate implements LlmClient {
  waiters: Array<() => void> = [];
  constructor(private readonly inner: LlmClient) {}
  async complete(req: LlmRequest, opts?: Parameters<LlmClient["complete"]>[1]): Promise<LlmResult> {
    await new Promise<void>((resolve, reject) => {
      this.waiters.push(resolve);
      opts?.signal?.addEventListener("abort", () => reject(opts.signal?.reason), { once: true });
    });
    return this.inner.complete(req, opts);
  }
  releaseAll(): void {
    this.waiters.splice(0).forEach((w) => w());
  }
}
