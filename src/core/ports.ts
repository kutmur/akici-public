import type { IntentInfo } from "./narration-mode";
import type { VoiceId } from "../shared/voices";
export type BaseLang = "tr" | "en";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}
export interface LlmRequest {
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
}

export interface LlmProgress {
  contentChars: number;
  reasoningChars: number;
}
export type LlmProviderId = "gemini" | "evren" | "fake";
export type TtsProviderId = "evren" | "azure" | "fake";

export interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
  thoughtTokens?: number;
}
export interface LlmResult {
  content: string;
  finishReason: "stop" | "length" | "other";

  usage?: { promptTokens: number; completionTokens: number };
  provider?: LlmProviderId;
  model?: string;
  usageDetail?: LlmUsage;

  costCr?: number;
  requestId?: string;
  dailyRemainingTokens?: number;
}
export interface LlmFailedUsage {
  usage?: LlmUsage;
  costCr?: number;
}
export interface LlmCompleteOptions {
  signal?: AbortSignal;
  onProgress?: (p: LlmProgress) => void;
  onFailedUsage?: (u: LlmFailedUsage) => void;
  onPermitWait?: () => void;
  onStart?: () => void;
}
export interface LlmClient {
  complete(req: LlmRequest, opts?: LlmCompleteOptions): Promise<LlmResult>;
}

export interface TtsRequest {
  text: string;

  voice: string;
}
export interface TtsResult {
  audio: Uint8Array;
  sampleRate: number;
  requestId?: string;

  quotaWeight?: number;
}
export interface TtsClient {
  readonly name: string;
  synthesize(req: TtsRequest, signal?: AbortSignal): Promise<TtsResult>;
}

export type TtsVoice = VoiceId;

export type StageName = "llm" | "validating" | "tts" | "assembling" | "verifying";
export type JobStatus = "queued" | StageName | "ready" | "failed";
export interface JobInput {
  prompt: string;
  language: "auto" | BaseLang;
}
export interface JobProgress {
  stage: StageName;
  done?: number;
  total?: number;
  detail?: string;
}
export interface Job {
  id: string;
  input: JobInput;
  status: JobStatus;
  progress?: JobProgress;
  createdAt: number;
  updatedAt: number;
  error?: { stage: StageName; code: string; message: string };
  result?: { explainerPath: string; name: string };
}
export interface JobRepository {
  create(input: JobInput, id?: string): Job;
  get(id: string): Job | undefined;
  list(): Job[];
  update(id: string, patch: Partial<Omit<Job, "id" | "input" | "createdAt">>): Job;
  subscribe(id: string, fn: (job: Job) => void): () => void;
}

export interface LlmAttempt {
  provider: LlmProviderId;
  model: string;
  ok: boolean;
  reason?:
    | "error"
    | "first_token_timeout"
    | "content_start_timeout"
    | "slow"
    | "stall"
    | "budget"
    | "circuit_open"
    | "safety"
    | "auth"
    | "quota";
  errorCode?: string;
  httpStatus?: number;
  providerStatus?: string;
  retryAfterMs?: number;
  message?: string;
  ms: number;
}

export interface JobCost {
  llmProvider?: LlmProviderId;
  llmModel?: string;
  requestedModel?: string;
  ttsProvider?: TtsProviderId;
  usedFallback: boolean;
  inputTok: number;
  outputTok: number;
  cachedTok: number;
  thoughtTok: number;
  costUsd: number;
  costCr: number;

  ttsCostUsd?: number;
  llmCostUsd?: number;
  ttsSeconds: number;
  attempts: LlmAttempt[];
  intent?: IntentInfo;
}

export interface JobRuntime {
  quotaKind: "system" | "cache";

  ownerId?: string | null;
  moderationStatus?: "pending" | "passed" | "flagged" | "unavailable";
  voice?: TtsVoice;

  cacheSourceJobId?: string;
  visibility?: "public" | "unlisted" | "private";
  promptVersion?: string;
  requestedModel?: string;
  geminiCapped?: boolean;
  intent?: IntentInfo;
}
export interface CostRecorder {
  recordLlm(r: { provider: LlmProviderId; model: string; usage?: LlmUsage; costCr?: number }): void;
  recordAttempt(a: LlmAttempt): void;
  recordTts(r: { provider: TtsProviderId; seconds: number; quotaWeight?: number }): void;
  markFallback(): void;
  snapshot(): JobCost;
}
export interface PricingTable {
  hasLlmPrice(provider: LlmProviderId, model: string): boolean;
  hasTtsPrice(provider: TtsProviderId, model: string): boolean;
  llmCost(provider: LlmProviderId, model: string, usage: LlmUsage, at: Date): { usd: number; cr: number };

  ttsCost(
    provider: TtsProviderId,
    model: string,
    seconds: number,
    at: Date,
    quotaWeight?: number,
  ): { usd: number; cr: number };
}
export interface SpendLedger {
  reserve(jobId: string, usd: number): Promise<void>;
  commit(jobId: string, actual: { provider: string; usd: number; cr: number; countUsd: boolean }): Promise<void>;
  release(jobId: string): Promise<void>;
  remaining(): Promise<{ usd: number; cr: number | null; day: string }>;
}
export interface PipelineContext {
  jobId: string;
  signal: AbortSignal;
  report(p: JobProgress): void;
  log: Logger;
  llm?: LlmClient;
  cost?: CostRecorder;
  runtime?: JobRuntime;

  workDir?: string;
}
export interface PipelineStage<I, O> {
  readonly name: StageName;
  run(input: I, ctx: PipelineContext): Promise<O>;
}

export interface ExplainerMeta {
  id: string;
  title: string;
  prompt: string;
  language: "auto" | BaseLang;

  createdAt: number;

  readyAt: number;

  durationS: number;
  cost?: JobCost;
}
export interface ArtifactStore {
  jobDir(jobId: string): string;
  writeExplainer(jobId: string, xml: string): Promise<string>;
  readExplainer(jobId: string): Promise<string>;
  writeMeta(jobId: string, meta: ExplainerMeta): Promise<void>;

  readMeta(jobId: string): Promise<ExplainerMeta | undefined>;

  listReady(): Promise<ExplainerMeta[]>;
}

export interface Clock {
  now(): number;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}
export type LogFields = Record<string, string | number | boolean | undefined>;
export interface Logger {
  info(msg: string, f?: LogFields): void;
  warn(msg: string, f?: LogFields): void;
  error(msg: string, f?: LogFields): void;
  child(f: LogFields): Logger;
}
