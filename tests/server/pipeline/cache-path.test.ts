import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PROMPT_VERSION } from "../../../src/core/prompt-hash";
import type { Job, JobCost, JobInput } from "../../../src/core/ports";
import type { JobInsertMeta, JobStorePatch, StoredJob } from "../../../src/core/ports/job-store";
import { FsArtifactStore } from "../../../src/server/adapters/fs/artifact-store";
import { nullLogger } from "../../../src/server/adapters/log";
import { FakeLlmClient, loadFixtureXml } from "../../../src/server/fakes/fake-llm";
import { FakeTtsEngine } from "../../../src/server/fakes/fake-tts";
import { InMemoryJobRepository } from "../../../src/server/jobs/repository";
import { PipelineOrchestrator, type JobPersistence } from "../../../src/server/pipeline/orchestrator";
import { AssembleStage } from "../../../src/server/pipeline/stages/assemble";
import { GenerateStage } from "../../../src/server/pipeline/stages/generate";
import { SynthesizeStage } from "../../../src/server/pipeline/stages/synthesize";
import { ValidateStage } from "../../../src/server/pipeline/stages/validate";
import { VerifyStage } from "../../../src/server/pipeline/stages/verify";
import type { SynthesisJob, SynthesisResult } from "../../../src/server/tts/engine";
import { sandbox, type Sandbox } from "./helpers";

const input: JobInput = { prompt: "Gunes Sistemi", language: "tr" };
const TITLE = "G\u00fcne\u015f Sistemi Nas\u0131l \u00c7al\u0131\u015f\u0131r?";

class RecordingEngine extends FakeTtsEngine {
  readonly requested: string[] = [];
  override async synthesize(jobs: SynthesisJob[]): Promise<SynthesisResult[]> {
    for (const j of jobs) this.requested.push(j.voice ?? "(default)");
    return super.synthesize(jobs);
  }
}

interface Built {
  orchestrator: PipelineOrchestrator;
  repository: InMemoryJobRepository;
  engine: RecordingEngine;
  llm: FakeLlmClient;
  source: StoredJob;
  loaded: string[];
  inserts: Map<string, JobInsertMeta>;
  updates: Map<string, JobStorePatch>;
}

function buildPipeline(
  sb: Sandbox,
  opts: {
    loadFails?: boolean;
    noLoader?: boolean;
    load?: (src: StoredJob, signal: AbortSignal) => Promise<string>;
  } = {},
): Built {
  const sleeper = { sleep: async () => {} };
  const llm = new FakeLlmClient({ sleeper });
  const engine = new RecordingEngine({ sleeper, delayMs: 0 });
  const artifacts = new FsArtifactStore(sb.outDir, nullLogger);
  const repository = new InMemoryJobRepository();
  const inserts = new Map<string, JobInsertMeta>();
  const updates = new Map<string, JobStorePatch>();
  const persistence: JobPersistence = {
    insert: (job: Job, meta) => void inserts.set(job.id, meta),
    update: (id, patch) => void updates.set(id, { ...updates.get(id), ...patch }),
    flush: async () => {},
  };
  const loaded: string[] = [];
  const source = { id: "j-source", artifactPrefix: "jobs/j-source" } as StoredJob;
  const orchestrator = new PipelineOrchestrator({
    repository,
    logger: nullLogger,
    artifacts,
    persistence,
    llmFactory: () => llm,
    ...(opts.noLoader
      ? {}
      : {
          loadCachedExplainer: async (src: StoredJob, signal: AbortSignal) => {
            loaded.push(src.id);
            if (opts.load) return opts.load(src, signal);
            if (opts.loadFails) throw new Error("storage down");
            return loadFixtureXml();
          },
        }),
    stages: {
      generate: new GenerateStage(llm, { now: () => Date.now(), sleep: async () => {} }, undefined),
      validate: new ValidateStage(llm),
      synthesize: new SynthesizeStage({ artifacts, engine, logger: nullLogger, voiceDir: sb.voiceDir }),
      assemble: new AssembleStage(),
      verify: new VerifyStage({ artifacts, voiceDir: sb.voiceDir }),
    },
  });
  return { orchestrator, repository, engine, llm, source, loaded, inserts, updates };
}

let sb: Sandbox;
let built: Built | undefined;
beforeEach(() => {
  sb = sandbox();
});
afterEach(async () => {
  await built?.orchestrator.drain();
  built = undefined;
  await sb.cleanup();
});

async function waitDone(b: Built, id: string): Promise<Job> {
  await b.orchestrator.drain();
  const job = b.repository.get(id);
  if (!job) throw new Error("job missing");
  return job;
}

describe("per-job voice", () => {
  it("flows from the runtime to the manifest entries and the insert meta", async () => {
    built = buildPipeline(sb);
    const job = built.orchestrator.submit(input, { quotaKind: "system", voice: "emre" });
    const done = await waitDone(built, job.id);
    expect(done.status).toBe("ready");
    const manifest = JSON.parse(readFileSync(join(sb.voiceDir, "manifest.json"), "utf8")) as {
      entries: Record<string, { voice: string }>;
    };
    const voices = Object.values(manifest.entries).map((e) => e.voice);
    expect(voices.length).toBeGreaterThan(0);
    expect(new Set(voices)).toEqual(new Set(["fake-emre"]));
    expect(new Set(built.engine.requested)).toEqual(new Set(["emre"]));
    const meta = built.inserts.get(job.id);
    expect(meta).toMatchObject({ quotaKind: "system", voice: "emre", promptVersion: PROMPT_VERSION });
  });

  it("keeps two voices apart in the cache", async () => {
    built = buildPipeline(sb);
    const a = built.orchestrator.submit(input, { quotaKind: "system", voice: "ece" });
    await waitDone(built, a.id);
    const b = built.orchestrator.submit(input, { quotaKind: "system", voice: "kaan" });
    const done = await waitDone(built, b.id);
    expect(done.status).toBe("ready");
    const manifest = JSON.parse(readFileSync(join(sb.voiceDir, "manifest.json"), "utf8")) as {
      entries: Record<string, { voice: string }>;
    };
    const voices = new Set(Object.values(manifest.entries).map((e) => e.voice));
    expect(voices).toEqual(new Set(["fake-ece", "fake-kaan"]));
  });
});

describe("submitFromCache", () => {
  it("skips the LLM, runs TTS with the new voice and ends ready as a cache job", async () => {
    built = buildPipeline(sb);
    const statuses: string[] = [];
    const job = built.orchestrator.submitFromCache(built.source, input, { quotaKind: "system", voice: "kaan" });
    built.repository.subscribe(job.id, (j: Job) => {
      if (statuses.at(-1) !== j.status) statuses.push(j.status);
    });
    const done = await waitDone(built, job.id);
    expect(done.status).toBe("ready");
    expect(built.llm.calls).toBe(0);
    expect(built.loaded).toEqual([built.source.id]);
    expect(new Set(built.engine.requested)).toEqual(new Set(["kaan"]));
    expect(done.result?.name).toBe(TITLE);
    expect(statuses).not.toContain("llm");
    expect(statuses).not.toContain("validating");
    expect(statuses).toContain("tts");
    const meta = built.inserts.get(job.id);
    expect(meta).toMatchObject({ quotaKind: "cache", cacheSourceJobId: built.source.id, voice: "kaan" });
    const patch = built.updates.get(job.id);
    expect(patch).toMatchObject({ status: "ready", title: TITLE });

    const cost: JobCost | undefined = patch?.cost;
    expect(cost?.llmProvider).toBeUndefined();
    expect(cost?.attempts).toEqual([]);
    expect(cost?.ttsSeconds).toBeGreaterThan(0);
  });

  it("fails the job when the cached explainer cannot be loaded", async () => {
    built = buildPipeline(sb, { loadFails: true });
    const job = built.orchestrator.submitFromCache(built.source, input, { quotaKind: "system", voice: "ece" });
    const done = await waitDone(built, job.id);
    expect(done.status).toBe("failed");
    expect(built.llm.calls).toBe(0);
  });

  it("a cancel while the cached explainer loads ends failed 'cancelled' and publishes nothing", async () => {
    let started!: () => void;
    const loading = new Promise<void>((r) => (started = r));
    built = buildPipeline(sb, {
      load: (_src, signal) =>
        new Promise<string>((_resolve, reject) => {
          started();
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        }),
    });
    const job = built.orchestrator.submitFromCache(built.source, input, { quotaKind: "system", voice: "kaan" });
    await loading;
    expect(built.orchestrator.cancel(job.id)).toBe(true);
    const done = await waitDone(built, job.id);
    expect(done.status).toBe("failed");
    expect(done.error?.code).toBe("cancelled");
    expect(built.engine.requested).toEqual([]);
    expect(built.llm.calls).toBe(0);
    const patch = built.updates.get(job.id);
    expect(patch?.status).not.toBe("ready");
    expect(patch?.artifactPrefix).toBeUndefined();
    expect(patch?.title).toBeUndefined();
  });

  it("needs loadCachedExplainer", () => {
    built = buildPipeline(sb, { noLoader: true });
    expect(() => built!.orchestrator.submitFromCache(built!.source, input, { quotaKind: "system" })).toThrow(
      /loadCachedExplainer/,
    );
  });
});
