import { tmpdir } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LlmClient, Logger } from "../../../src/core/ports";
import { ConfigError } from "../../../src/core/errors";
import { join, resolve } from "node:path";
import { FsArtifactStore } from "../../../src/server/adapters/fs/artifact-store";
import { createTestDb } from "../../../src/server/db/testing";
import { closingWith } from "./helpers";
import { createContainer, type Container } from "../../../src/server/container";
import { createCostRecorder } from "../../../src/server/llm/cost-recorder";

function spyLogger() {
  const children: unknown[] = [];
  const logger: Logger = {
    info() {},
    warn() {},
    error() {},
    child(f) {
      children.push(f);
      return logger;
    },
  };
  return { logger, children };
}
const llm: LlmClient = { complete: async () => ({ content: "", finishReason: "stop" }) as never };
const dirs = { outDir: "/tmp/x-out", voiceDir: "/tmp/x-voice" };
const made: Array<Pick<Container, "close">> = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(made.splice(0).map((c) => c.close()));
});
const baseEnv = { PGLITE_MEMORY: "1", DATA_DIR: join(tmpdir(), "x-wiring-data"), CLERK_SECRET_KEY: "zz-clerk-secret" };
const build = async (env: Record<string, string>, overrides: Parameters<typeof createContainer>[1]) => {
  const db = await createTestDb();
  const c = await createContainer({ ...baseEnv, ...env }, { ...overrides, db });
  made.push(closingWith(c, db));
  return c;
};

describe("createContainer real-vendor wiring", () => {
  it("builds the EVREN speech engine with a child logger tagged component=evren-tts", async () => {
    const { logger, children } = spyLogger();
    await build({ EVREN_API_KEY: "k", EVREN_TTS_VOICE: "kaan" }, { logger, llm, ...dirs });
    expect(children).toContainEqual({ component: "evren-tts" });
  });

  it("builds one shared EVREN limiter sized by EVREN_CONCURRENCY", async () => {
    const { logger } = spyLogger();
    const c = await build({ EVREN_API_KEY: "k", EVREN_CONCURRENCY: "5" }, { logger, llm, ...dirs });
    expect(c.evrenLimiter.max).toBe(5);
    const fake = await build({ FAKE_VENDORS: "1" }, { logger, ...dirs });
    expect(fake.evrenLimiter.max).toBe(8);
  });

  it("puts submit-time moderation and intent on the interactive lane and chat on the pipeline lane", async () => {
    const paths: string[] = [];
    const hanging: typeof fetch = (input, init) => {
      paths.push(new URL(new Request(input, init).url).pathname);
      return new Promise<Response>((_, reject) => {
        const signal = init?.signal;
        if (signal?.aborted) reject(signal.reason);
        signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    };
    vi.stubGlobal("fetch", hanging);
    const { logger } = spyLogger();
    const c = await build(
      { EVREN_API_KEY: "k", EVREN_CONCURRENCY: "2", EVREN_INTERACTIVE_RESERVE: "1" },
      { logger, ...dirs },
    );
    const limiter = c.evrenLimiter;
    const held = await limiter.acquire("pipeline");
    const settle = async (
      run: (signal: AbortSignal) => Promise<unknown>,
      path: string,
      lane: "interactive" | "pipeline",
    ) => {
      const ctl = new AbortController();
      const pending = run(ctl.signal).catch(() => undefined);
      await vi.waitFor(() =>
        lane === "interactive"
          ? expect(paths.some((p) => p.endsWith(path))).toBe(true)
          : expect(limiter.waiting("pipeline")).toBe(1),
      );
      ctl.abort(new Error("done"));
      await pending;
    };

    await settle((signal) => c.moderator.check("prompt", signal), "/moderations", "interactive");
    expect(limiter.inFlight).toBe(1);
    await settle((signal) => c.intent.decide("prompt", signal), "/systemone", "interactive");
    expect(limiter.inFlight).toBe(1);
    await settle(
      (signal) => c.llmFactory({ quotaKind: "system" }, createCostRecorder()).complete({ messages: [] }, { signal }),
      "/chat/completions",
      "pipeline",
    );
    expect(paths.some((p) => p.endsWith("/chat/completions"))).toBe(false);
    expect(limiter.waiting()).toBe(0);
    held();
    expect(limiter.inFlight).toBe(0);
  });

  it("fails on a missing EVREN key by variable name", async () => {
    const { logger } = spyLogger();
    await expect(build({}, { logger, llm, ...dirs })).rejects.toThrow(ConfigError);
    await expect(build({}, { logger, llm, ...dirs })).rejects.toThrow(/EVREN_API_KEY/);
  });

  it("uses fakes with FAKE_VENDORS and needs no keys", async () => {
    const { logger, children } = spyLogger();
    await build({ FAKE_VENDORS: "1" }, { logger, ...dirs });
    expect(children).not.toContainEqual({ component: "evren-tts" });
  });

  it("defaults the scratch artifact dir to DATA_DIR/work/jobs", async () => {
    const { logger } = spyLogger();
    const fake = await build({ FAKE_VENDORS: "1" }, { logger, voiceDir: dirs.voiceDir });
    const expected = resolve(baseEnv.DATA_DIR, "work", "jobs");
    expect((fake.artifacts as FsArtifactStore).root).toBe(expected);
    const real = await build({ EVREN_API_KEY: "k" }, { logger, llm, voiceDir: dirs.voiceDir });
    expect((real.artifacts as FsArtifactStore).root).toBe(expected);
  });
});
