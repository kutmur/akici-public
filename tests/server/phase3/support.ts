import { readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { count, eq } from "drizzle-orm";
import type { Hono } from "hono";
import type { AppEnv } from "../../../src/server/http/env";
import type { CostRecorder, Job, JobRuntime, LlmClient, LlmRequest, LlmResult } from "../../../src/core/ports";
import type { JobInput } from "../../../src/core/ports";
import { createLogger } from "../../../src/server/adapters/log";
import type { Container, ContainerOverrides } from "../../../src/server/container";
import type { DbHandle } from "../../../src/server/db/client";
import { jobs, spendReservations } from "../../../src/server/db/schema";
import { createTestDb } from "../../../src/server/db/testing";
import { createApp } from "../../../src/server/http/app";
import { newJobId } from "../../../src/server/jobs/repository";
import { PgUserStore } from "../../../src/server/db/adapters/users";
import { loadAuthConfig } from "../../../src/server/config";
import {
  fakeContainer,
  sandbox,
  seedTestUser,
  settled,
  TEST_USER,
  testHeaders,
  withTestAuth,
  type Sandbox,
} from "../pipeline/helpers";

export const PROMPT = { prompt: "Fotosentez nasil calisir?", language: "tr" } as const;
export const INPUT: JobInput = { prompt: PROMPT.prompt, language: "tr" };

export interface Booted {
  c: Container;
  app: Hono<AppEnv>;

  logs: string[];

  req(path: string, init?: RequestInit): Promise<Response>;

  post(
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<{ status: number; json: Record<string, unknown> & { job?: Job } }>;

  finish(id: string): Promise<Job>;
}

export interface Rig {
  sb: Sandbox;
  db: DbHandle;

  storageDir: string;
  boot(env?: Record<string, string>, overrides?: ContainerOverrides): Promise<Booted>;

  rowCount(id: string): Promise<number>;

  reservations(): Promise<number>;

  publicKeys(prefix: string): string[];
  privateKeys(prefix: string): string[];
  cleanup(): Promise<void>;
}

export async function makeRig(): Promise<Rig> {
  const sb = sandbox();
  const db = await createTestDb();
  await seedTestUser(new PgUserStore(db.db), loadAuthConfig({}).termsVersion);
  const storageDir = join(sb.dir, "storage");
  const walk = (dir: string, rel: string): string[] => {
    if (!existsSync(dir)) return [];
    return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(join(dir, e.name), `${rel}${e.name}/`) : [`${rel}${e.name}`],
    );
  };
  const rig: Rig = {
    sb,
    db,
    storageDir,
    async boot(env = {}, overrides = {}) {
      const logs: string[] = [];
      const logger = createLogger({ sink: (l) => logs.push(l) });
      const c = await fakeContainer(sb, { AKICI_PROMPT_CACHE: "0", ...env }, { logger, db, ...overrides });
      const app = createApp({
        getContainer: () => c,
        logger,
        localFiles: { dir: join(storageDir, "public"), prefix: "/files" },
      });
      const req = (path: string, init?: RequestInit) => Promise.resolve(app.request(path, withTestAuth(init)));
      return {
        c,
        app,
        logs,
        req,
        async post(body = PROMPT, headers) {
          const res = await req("/api/jobs", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              ...testHeaders(),
              ...headers,
            },
            body: JSON.stringify(body),
          });
          return { status: res.status, json: (await res.json()) as Record<string, unknown> & { job?: Job } };
        },
        finish: async (id) => {
          const job = await settled(c, id);
          if (job.status === "ready") await c.contentGate.evaluateById(id);
          return job;
        },
      };
    },
    async rowCount(id) {
      const [r] = await db.db.select({ n: count() }).from(jobs).where(eq(jobs.id, id));
      return r?.n ?? 0;
    },
    async reservations() {
      const [r] = await db.db.select({ n: count() }).from(spendReservations);
      return r?.n ?? 0;
    },
    publicKeys: (prefix) => walk(join(storageDir, "public", prefix), prefix).sort(),
    privateKeys: (prefix) => walk(join(storageDir, "private", prefix), prefix).sort(),
    async cleanup() {
      await sb.cleanup();
      await db.close().catch(() => {});
    },
  };
  return rig;
}

export async function until(pred: () => boolean | Promise<boolean>, what: string): Promise<void> {
  for (let i = 0; i < 500; i++) {
    if (await pred()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`timeout waiting for ${what}`);
}

export class Hold {
  waiting = 0;
  private isOpen = false;
  private waiters: Array<() => void> = [];
  async wait(signal?: AbortSignal): Promise<void> {
    if (this.isOpen) return;
    this.waiting++;
    await new Promise<void>((resolve, reject) => {
      this.waiters.push(resolve);
      if (signal?.aborted) reject(signal.reason);
      signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  }
  open(): void {
    this.isOpen = true;
    this.waiters.splice(0).forEach((w) => w());
  }
}

export function holdLlm(base: Container, hold: Hold): NonNullable<ContainerOverrides["llmFactory"]> {
  return (runtime: JobRuntime, cost: CostRecorder): LlmClient => {
    const inner = base.llmFactory(runtime, cost);
    return {
      async complete(req: LlmRequest, opts?: Parameters<LlmClient["complete"]>[1]): Promise<LlmResult> {
        await hold.wait(opts?.signal);
        return inner.complete(req, opts);
      },
    };
  };
}

export { newJobId, TEST_USER };
