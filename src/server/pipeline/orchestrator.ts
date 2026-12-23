import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { isAppError, ProviderUnavailableError } from "../../core/errors";
import type {
  ArtifactStore,
  Clock,
  CostRecorder,
  Job,
  JobCost,
  JobInput,
  JobProgress,
  JobRepository,
  JobRuntime,
  LlmClient,
  Logger,
  PipelineContext,
  PipelineStage,
  PricingTable,
  SpendLedger,
  StageName,
} from "../../core/ports";
import { scrubText } from "../adapters/log";
import { createCostRecorder, type JobCostRecorder } from "../llm/cost-recorder";
import { isJobId } from "../jobs/repository";
import { redact, redactDeep } from "../redact";
import type { CancelReason } from "../refund-policy";
import type { JobInsertMeta, JobStorePatch, StoredJob } from "../../core/ports/job-store";
import { PROMPT_VERSION } from "../../core/prompt-hash";
import { modeOfVersion } from "../../core/model-key";
import type { NarrationMode } from "../../core/narration-mode";
import type { VoiceEntry } from "../../timeline/voice";
import { PublishError, QueueClosedError, QueueFullError } from "./errors";
import { createJobTrace, type JobTrace } from "./trace";
import type { AssembledArtifact, PipelineResult, SynthesizedArtifact } from "./types";

export interface PipelineStages {
  generate: PipelineStage<JobInput, string>;
  validate: PipelineStage<string, string>;
  synthesize: PipelineStage<string, SynthesizedArtifact>;
  assemble: PipelineStage<SynthesizedArtifact, AssembledArtifact>;
  verify: PipelineStage<AssembledArtifact, PipelineResult>;
}

export interface JobPersistence {
  insert(job: Job, meta: JobInsertMeta): void;
  update(id: string, patch: JobStorePatch): void;

  flush(id?: string): Promise<void>;
}

export interface PublishRequest {
  jobId: string;
  signal: AbortSignal;
  log: Logger;
  xml: string;
  entries: Record<string, VoiceEntry>;
  durationS: number;
}

export type JobPublisher = ((req: PublishRequest) => Promise<{ artifactPrefix: string; durationS: number }>) & {
  discard(jobId: string): Promise<void>;
};

export interface OrchestratorDeps {
  repository: JobRepository;
  stages: PipelineStages;
  logger: Logger;

  artifacts: ArtifactStore;
  persistence?: JobPersistence;

  publisher?: JobPublisher;

  traceSink?: (jobId: string, file: string) => Promise<void>;

  onReady?: (jobId: string) => Promise<void> | void;

  loadCachedExplainer?: (source: StoredJob, signal: AbortSignal) => Promise<string>;

  maxConcurrent?: number;

  maxQueued?: number;

  llmFactory?: (runtime: JobRuntime, cost: CostRecorder, log?: Logger) => LlmClient;
  pricing?: PricingTable;
  spend?: SpendLedger;
  clock?: Pick<Clock, "now">;
  cacheKeyFor?: (model: string, mode?: NarrationMode) => string | undefined;
}

const DEFAULT_RUNTIME: JobRuntime = { quotaKind: "system" };

interface Entry {
  job: Job;

  runtime: JobRuntime;
  controller: AbortController;
  trace: JobTrace;

  cacheSource?: StoredJob;

  finalizing: boolean;

  cancelReason?: CancelReason;
}

const CANCEL_MESSAGES: Record<CancelReason, string> = {
  cancelled: "The job was cancelled.",
  source_deleted: "The source explainer was deleted.",
};

const PROGRESS_TRACE_INTERVAL_MS = 2000;

function listOf(e: { message: string; failures?: unknown; problems?: unknown }): string[] {
  const items = [e.failures, e.problems].find((x): x is unknown[] => Array.isArray(x) && x.length > 0) ?? [];
  return items.map((i) => String(i));
}

export function publicMessage(message: string): string {
  return redact(message.split("\n")[0]?.trim() || "The job failed.").slice(0, 500);
}

export function describeError(e: { message: string; failures?: unknown; problems?: unknown }): string {
  const items = [e.failures, e.problems].find((x): x is unknown[] => Array.isArray(x) && x.length > 0) ?? [];
  const head = publicMessage(e.message);
  if (!items.length) return head;
  const detail = items
    .slice(0, 3)
    .map((i) => publicMessage(String(i)))
    .join("; ");
  return `${head}: ${detail}`.slice(0, 500);
}

export class PipelineOrchestrator {
  private readonly waiting: Entry[] = [];
  private readonly running = new Map<string, Entry>();

  private readonly cancelling = new Set<string>();

  private readonly pending = new Set<Promise<void>>();
  private readonly readyHooks = new Set<Promise<void>>();
  private readonly queueListeners = new Set<() => void>();
  private readonly maxConcurrent: number;
  private readonly maxQueued: number;
  private closed = false;

  constructor(private readonly deps: OrchestratorDeps) {
    this.maxConcurrent = deps.maxConcurrent ?? 1;
    this.maxQueued = deps.maxQueued ?? 3;
  }

  submit(input: JobInput, runtime: JobRuntime = DEFAULT_RUNTIME, opts: { id?: string; requestId?: string } = {}): Job {
    return this.enqueue(input, runtime, opts);
  }

  submitFromCache(source: StoredJob, input: JobInput, runtime: JobRuntime, opts: { id?: string } = {}): Job {
    if (!this.deps.loadCachedExplainer) throw new Error("loadCachedExplainer is not configured");
    return this.enqueue(input, { ...runtime, quotaKind: "cache", cacheSourceJobId: source.id }, opts, source);
  }

  private enqueue(
    input: JobInput,
    runtime: JobRuntime,
    opts: { id?: string; requestId?: string },
    cacheSource?: StoredJob,
  ): Job {
    if (this.closed) throw new QueueClosedError();
    if (opts.id !== undefined && !isJobId(opts.id)) throw new Error("Invalid job id");
    if (this.running.size >= this.maxConcurrent && this.waiting.length >= this.maxQueued) {
      throw new QueueFullError();
    }
    const job = this.deps.repository.create(input, opts.id);

    this.deps.persistence?.insert(job, {
      quotaKind: runtime.quotaKind,
      ownerId: runtime.ownerId ?? null,
      moderationStatus: runtime.moderationStatus,
      voice: runtime.voice,
      promptVersion: runtime.promptVersion ?? PROMPT_VERSION,
      ...(runtime.requestedModel ? { requestedModel: runtime.requestedModel } : {}),
      cacheSourceJobId: runtime.cacheSourceJobId ?? null,
      visibility: runtime.visibility,
    });
    try {
      const terminal = this.deps.logger.child({ jobId: job.id });
      try {
        mkdirSync(this.deps.artifacts.jobDir(job.id), { recursive: true });
      } catch (e) {
        terminal.warn("Could not create the job directory", { error: e instanceof Error ? e.message : "unknown" });
      }
      const trace = createJobTrace({
        file: join(this.deps.artifacts.jobDir(job.id), "trace.jsonl"),
        jobId: job.id,
        terminal,
      });
      trace.logger.info("job.submitted", {
        promptLength: input.prompt.length,
        language: input.language,
        ...(runtime.requestedModel ? { requestedModel: runtime.requestedModel } : {}),
        ...(runtime.geminiCapped ? { geminiCapped: true } : {}),
        ...(opts.requestId ? { requestId: opts.requestId } : {}),
      });
      if (runtime.intent) {
        const { mode, prob, model, ms, fallback } = runtime.intent;
        trace.logger.info("intent.decided", { mode, prob, model, ms, ...(fallback ? { fallback } : {}) });
      }

      this.waiting.push({
        job,
        runtime,
        controller: new AbortController(),
        trace,
        finalizing: false,
        cacheSource,
      });
    } catch (e) {
      this.fail(job.id, "llm", "submit_failed", "The job could not be started.");
      throw e;
    }
    this.pump();
    this.notifyQueue();
    return job;
  }

  queuePosition(id: string): number | undefined {
    const i = this.waiting.findIndex((e) => e.job.id === id);
    return i < 0 ? undefined : i + 1;
  }

  onQueueChange(fn: () => void): () => void {
    this.queueListeners.add(fn);
    return () => {
      this.queueListeners.delete(fn);
    };
  }

  private notifyQueue(): void {
    for (const fn of [...this.queueListeners]) {
      try {
        fn();
      } catch (e) {
        this.deps.logger.warn("queue.listener_failed", { error: e instanceof Error ? redact(e.message) : "unknown" });
      }
    }
  }

  hasActiveJob(ownerId: string): boolean {
    const active = (e: Entry): boolean => {
      if (e.runtime.ownerId !== ownerId) return false;
      const status = this.deps.repository.get(e.job.id)?.status;
      return status !== undefined && status !== "ready" && status !== "failed";
    };
    return this.waiting.some(active) || [...this.running.values()].some(active);
  }

  cancel(id: string, reason: CancelReason = "cancelled"): boolean {
    const queued = this.waiting.findIndex((e) => e.job.id === id);
    if (queued >= 0) {
      const [entry] = this.waiting.splice(queued, 1);
      this.cancelling.add(id);
      this.track(this.cancelQueued(entry!, reason).finally(() => this.cancelling.delete(id)));
      this.notifyQueue();
      return true;
    }
    if (this.cancelling.has(id)) return true;
    const entry = this.running.get(id);

    if (!entry || entry.finalizing) return false;
    entry.cancelReason ??= reason;
    entry.controller.abort(new Error("cancelled"));
    return true;
  }

  close(): void {
    this.closed = true;
  }

  abortRunning(): number {
    let aborted = 0;
    for (const id of [...this.running.keys()]) if (this.cancel(id)) aborted++;
    return aborted;
  }

  async flushPersistence(id: string): Promise<void> {
    await this.deps.persistence?.flush(id);
  }

  async drain(): Promise<void> {
    for (;;) {
      while (this.pending.size || this.readyHooks.size) {
        await Promise.allSettled([...this.pending, ...this.readyHooks]);
      }
      await this.deps.persistence?.flush();
      if (!this.pending.size && !this.readyHooks.size) return;
    }
  }

  private async closeTrace(trace: JobTrace): Promise<void> {
    await trace.close();
    const sink = this.deps.traceSink;
    if (!sink) return;
    try {
      await sink(trace.jobId, join(this.deps.artifacts.jobDir(trace.jobId), "trace.jsonl"));
    } catch (e) {
      this.deps.logger.warn("trace.upload_failed", {
        jobId: trace.jobId,
        error: e instanceof Error ? redact(e.message).slice(0, 300) : "unknown",
      });
    }
  }

  private track(task: Promise<void>): void {
    const tracked: Promise<void> = task.finally(() => {
      this.pending.delete(tracked);
    });
    this.pending.add(tracked);
  }

  private pump(): boolean {
    let moved = false;
    while (!this.closed && this.running.size < this.maxConcurrent && this.waiting.length) {
      const entry = this.waiting.shift()!;
      moved = true;
      this.running.set(entry.job.id, entry);
      this.track(
        this.execute(entry).finally(() => {
          this.running.delete(entry.job.id);
          if (this.pump()) this.notifyQueue();
        }),
      );
    }
    return moved;
  }

  private async cancelQueued({ job, trace, runtime }: Entry, reason: CancelReason): Promise<void> {
    const message = CANCEL_MESSAGES[reason];
    try {
      const empty = this.finalCost(createCostRecorder());
      trace.event("info", "job.cost", { ...empty });
      this.traceFailure(trace, "llm", reason, message);
      await this.commitSpend(job.id, empty, runtime);
      this.deps.persistence?.update(job.id, { cost: empty });
      await this.closeTrace(trace);
    } finally {
      this.fail(job.id, "llm", reason, message);
    }
  }

  private finalCost(cost: JobCostRecorder): JobCost {
    const { pricing, clock } = this.deps;
    return pricing ? cost.finalize(pricing, new Date(clock ? clock.now() : Date.now())) : cost.snapshot();
  }

  private async commitSpend(jobId: string, final: JobCost, runtime: JobRuntime): Promise<void> {
    const { spend, logger } = this.deps;
    if (!spend) return;
    try {
      await spend.commit(jobId, {
        provider: final.llmProvider ?? "none",

        usd: runtime.quotaKind === "system" ? final.costUsd : (final.ttsCostUsd ?? 0),
        cr: final.costCr,
        countUsd: true,
      });
    } catch (e) {
      logger.warn("spend.commit_failed", { jobId, error: e instanceof Error ? redact(e.message) : "unknown" });
    }
  }

  private fail(id: string, stage: StageName, code: string, message: string): void {
    this.deps.repository.update(id, { status: "failed", progress: undefined, error: { stage, code, message } });
  }

  private traceFailure(
    trace: JobTrace,
    stage: StageName,
    code: string,
    message: string,
    problems: string[] = [],
  ): void {
    this.deps.logger.warn("job.failed", { jobId: trace.jobId, stage, code });
    trace.event(
      "error",
      "job.failed",
      redactDeep({ stage, code, message, ...(problems.length ? { problems } : {}) }) as Record<string, unknown>,
    );
  }

  private async execute(entry: Entry): Promise<void> {
    await this.executeJob(entry);
  }

  private async executeJob(entry: Entry): Promise<void> {
    const { job, controller, trace, runtime } = entry;
    const { repository, stages } = this.deps;
    let cost: JobCostRecorder | undefined;
    let llm: LlmClient | undefined;
    let spendDone: Promise<void> = Promise.resolve();
    let settled = false;

    const settle = (): JobCost => {
      const final = this.finalCost((cost ??= createCostRecorder()));
      if (!settled) {
        settled = true;
        if (runtime.requestedModel) final.requestedModel = runtime.requestedModel;
        if (runtime.intent) {
          final.intent = runtime.intent;
          final.costCr += runtime.intent.costCr;
        }
        const actualKey =
          final.llmModel && this.deps.cacheKeyFor
            ? this.deps.cacheKeyFor(final.llmModel, runtime.intent?.mode ?? modeOfVersion(runtime.promptVersion))
            : undefined;
        const intentCr = final.intent?.costCr ?? 0;
        this.deps.persistence?.update(job.id, {
          cost: intentCr > 0 ? { ...final, costCr: final.costCr - intentCr } : final,
          ...(actualKey && actualKey !== runtime.promptVersion ? { promptVersion: actualKey } : {}),
        });
        trace.event("info", "job.cost", { ...final });
        spendDone = this.commitSpend(job.id, final, runtime);
      }
      return final;
    };
    const jobLog = trace.logger;
    const startedAt = Date.now();
    let stage: StageName = "llm";
    let published = false;
    let readyWritten = false;

    const finishFailed = async (code: string, message: string, problems: string[] = []): Promise<void> => {
      settle();
      this.traceFailure(trace, stage, code, message, problems);
      await spendDone;
      await this.closeTrace(trace);

      if (published && !readyWritten && this.deps.publisher) {
        try {
          await this.deps.publisher.discard(job.id);
        } catch (e) {
          jobLog.warn("publish.discard_failed", { error: e instanceof Error ? redact(e.message) : "unknown" });
        }
      }
      this.fail(job.id, stage, code, message);
    };
    try {
      cost = createCostRecorder();
      try {
        llm = entry.cacheSource
          ? undefined
          : this.deps.llmFactory?.(runtime, cost, jobLog.child({ component: "llm", jobId: job.id }));
      } catch (e) {
        throw isAppError(e) ? e : new ProviderUnavailableError("The LLM provider could not be set up.", { cause: e });
      }
      const jobCost = cost;
      const run = async <I, O>(s: PipelineStage<I, O>, input: I): Promise<O> => {
        stage = s.name;
        controller.signal.throwIfAborted();
        repository.update(job.id, { status: s.name, progress: { stage: s.name } });
        const log = jobLog.child({ stage: s.name });
        const started = Date.now();
        let lastProgress = 0;
        log.info("stage.start");
        const ctx: PipelineContext = {
          jobId: job.id,
          workDir: this.deps.artifacts.jobDir(job.id),
          signal: controller.signal,
          log,
          llm,
          cost: jobCost,
          runtime,
          report: (p: JobProgress) => {
            if (repository.get(job.id)?.status !== s.name) return;
            repository.update(job.id, { progress: p });
            const t = Date.now();
            if (t - lastProgress >= PROGRESS_TRACE_INTERVAL_MS) {
              lastProgress = t;
              trace.event("info", "progress", { stage: s.name, detail: p.detail, done: p.done, total: p.total });
            }
          },
        };
        try {
          const out = await s.run(input, ctx);
          log.info("stage.end", { durationMs: Date.now() - started });
          return out;
        } catch (e) {
          log.error("stage.failed", { durationMs: Date.now() - started, error: e instanceof Error ? e.message : "?" });
          throw e;
        }
      };
      let checked: string;
      if (entry.cacheSource) {
        const source = entry.cacheSource;
        stage = "tts";
        controller.signal.throwIfAborted();
        const load = this.deps.loadCachedExplainer;
        if (!load) throw new Error("loadCachedExplainer is not configured");
        checked = await load(source, controller.signal);
        controller.signal.throwIfAborted();
      } else {
        const xml = await run(stages.generate, job.input);
        checked = await run(stages.validate, xml);
      }
      const synthesized = await run(stages.synthesize, checked);
      const assembled = await run(stages.assemble, synthesized);
      const result = await run(stages.verify, assembled);
      let artifactPrefix: string | undefined;
      let durationS = assembled.duration;
      if (this.deps.publisher) {
        stage = "verifying";
        controller.signal.throwIfAborted();
        try {
          const pub = await this.deps.publisher({
            jobId: job.id,
            signal: controller.signal,
            log: jobLog,
            xml: assembled.xml,
            entries: assembled.entries,
            durationS: assembled.duration,
          });
          published = true;
          artifactPrefix = pub.artifactPrefix;
          durationS = pub.durationS;
        } catch (e) {
          if (controller.signal.aborted || isAppError(e)) throw e;
          throw new PublishError(
            `Could not publish the explainer: ${e instanceof Error ? redact(e.message) : "unknown"}`,
            {
              cause: e,
            },
          );
        }
        controller.signal.throwIfAborted();
      }
      const readyAt = Date.now();
      const final = this.finalCost(jobCost);
      settle();
      jobLog.info("job.ready", { name: result.name, durationS, totalMs: readyAt - startedAt });
      await spendDone;
      await this.closeTrace(trace);

      controller.signal.throwIfAborted();
      entry.finalizing = true;

      this.deps.persistence?.update(job.id, {
        status: "ready",
        progress: undefined,
        title: result.name,
        durationS,
        cost: final,
        ...(artifactPrefix ? { artifactPrefix } : {}),
      });
      await this.deps.persistence?.flush(job.id);
      readyWritten = true;
      repository.update(job.id, { status: "ready", progress: undefined, result });
      if (artifactPrefix) {
        const hook = Promise.resolve()
          .then(() => this.deps.onReady?.(job.id))
          .catch((e: unknown) => {
            jobLog.warn("job.on_ready_failed", { error: e instanceof Error ? redact(e.message) : "unknown" });
          })
          .finally(() => this.readyHooks.delete(hook));
        this.readyHooks.add(hook);
      }
    } catch (e) {
      if (controller.signal.aborted) {
        const reason = entry.cancelReason ?? "cancelled";
        return finishFailed(reason, CANCEL_MESSAGES[reason]);
      }
      if (isAppError(e)) {
        return finishFailed(
          e.code,
          describeError(e),
          listOf(e).map((p) => redact(scrubText(p))),
        );
      }
      jobLog.error("Job crashed", { stage, error: e instanceof Error ? e.message : "unknown" });
      await finishFailed("internal_error", "An unexpected error occurred.");
    }
  }
}
