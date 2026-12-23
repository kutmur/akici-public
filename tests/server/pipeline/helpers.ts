import type { IncomingMessage } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { UserStore } from "../../../src/core/ports/users";
import type { Job, LlmClient, LlmRequest, LlmResult } from "../../../src/core/ports";
import { nullLogger } from "../../../src/server/adapters/log";
import type { DbHandle } from "../../../src/server/db/client";
import { createTestDb } from "../../../src/server/db/testing";
import { llmCircuitBreaker } from "../../../src/server/llm/circuit-breaker";
import { createContainer, type Container, type ContainerOverrides } from "../../../src/server/container";

export interface Sandbox {
  dir: string;
  outDir: string;
  voiceDir: string;

  containers: Array<Pick<Container, "close">>;
  cleanup(): Promise<void>;
}

export function sandbox(): Sandbox {
  const dir = mkdtempSync(join(tmpdir(), "pipeline-"));
  llmCircuitBreaker.reset();
  const containers: Sandbox["containers"] = [];
  return {
    dir,
    outDir: join(dir, "jobs"),
    voiceDir: join(dir, "voice"),
    containers,
    async cleanup() {
      await Promise.all(containers.map((c) => c.close()));
      rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 25 });

      llmCircuitBreaker.reset();
    },
  };
}

export function closingWith(c: Pick<Container, "close">, db: DbHandle): Pick<Container, "close"> {
  return {
    close: async (o) => {
      const r = await c.close(o);
      await db.close().catch(() => {});
      return r;
    },
  };
}

export async function fakeContainer(
  sb: Sandbox,
  env: Record<string, string> = {},
  overrides: ContainerOverrides = {},
): Promise<Container> {
  const db = overrides.db ?? (await createTestDb());
  const c = await createContainer(
    {
      FAKE_VENDORS: "1",
      PGLITE_MEMORY: "1",
      QUOTA_DAILY: "1000",
      DATA_DIR: sb.dir,
      RATE_LIMIT_PER_IP_PER_MIN: "100000",
      RATE_LIMIT_JOBS_PER_IP_PER_HOUR: "100000",
      ...env,
    },
    { logger: nullLogger, outDir: sb.outDir, voiceDir: sb.voiceDir, fakeDelayScale: 0, ...overrides, db },
  );
  sb.containers.push(overrides.db ? c : closingWith(c, db));

  if ((await c.users.get(TEST_USER))?.acceptedTermsVersion !== c.auth.termsVersion) {
    await seedTestUser(c.users, c.auth.termsVersion);
  }
  return c;
}

export async function seedTestUser(users: UserStore, termsVersion: string): Promise<void> {
  await users.upsertFromAuth({ id: TEST_USER, email: `${TEST_USER}@fake.local` });
  await users.acceptTerms(TEST_USER, termsVersion);
}

export const TEST_USER = "tester";

export function testHeaders(user: string = TEST_USER): Record<string, string> {
  return { authorization: `Bearer fake:${user}`, "x-turnstile-token": "fake-ok" };
}

export function withDefaultTestHeaders<H extends (req: IncomingMessage, ...rest: never[]) => unknown>(handler: H): H {
  const wrapped = (req: IncomingMessage, ...rest: never[]): unknown => {
    for (const [k, v] of Object.entries(testHeaders())) {
      if (req.headers[k] !== undefined) continue;
      req.headers[k] = v;
      req.rawHeaders.push(k, v);
    }
    return handler(req, ...rest);
  };
  return wrapped as H;
}

export function withTestAuth(init: RequestInit = {}): RequestInit {
  const given = new Headers(init.headers);
  const merged = new Headers(testHeaders());
  given.forEach((v, k) => merged.set(k, v));
  return { ...init, headers: merged };
}

export function settled(c: Container, id: string): Promise<Job> {
  return new Promise((resolve) => {
    const done = (j: Job | undefined) => j && (j.status === "ready" || j.status === "failed") && resolve(j);
    const off = c.repository.subscribe(id, (j) => {
      if (j.status === "ready" || j.status === "failed") {
        off();
        resolve(j);
      }
    });
    done(c.repository.get(id));
  });
}

export class GatedLlm implements LlmClient {
  active = 0;
  maxActive = 0;
  started: string[] = [];
  private waiters: Array<() => void> = [];
  constructor(private readonly inner: LlmClient) {}
  async complete(req: LlmRequest, opts?: Parameters<LlmClient["complete"]>[1]): Promise<LlmResult> {
    this.active++;
    this.maxActive = Math.max(this.maxActive, this.active);
    this.started.push(req.messages.at(-1)?.content ?? "");
    await new Promise<void>((r) => this.waiters.push(r));
    try {
      return await this.inner.complete(req, opts);
    } finally {
      this.active--;
    }
  }
  get waiting(): number {
    return this.waiters.length;
  }
  release(): void {
    this.waiters.shift()?.();
  }
}
