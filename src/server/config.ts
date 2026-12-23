import { z } from "zod";
import { ConfigError } from "../core/errors";
import { DEV_API_PORT } from "../shared/server-paths";
import { VOICES, type VoiceId } from "../shared/voices";
import { registerSecret } from "./redact";

type Env = Record<string, string | undefined>;

const HINT = "Copy .env.example to .env and fill in the values.";

const str = () => z.preprocess((v) => (v === "" ? undefined : v), z.string().min(1).optional());

const tstr = () =>
  z.preprocess((v) => (typeof v === "string" ? v.trim() || undefined : v), z.string().min(1).optional());
const num = (min: number) =>
  z.preprocess((v) => (v === "" || v === undefined ? undefined : Number(v)), z.number().min(min).optional());
const flag = z.preprocess(
  (v) => (typeof v === "string" ? ["1", "true", "yes", "on"].includes(v.toLowerCase()) : false),
  z.boolean(),
);

function parse<S extends z.ZodTypeAny>(
  schema: S,
  raw: Record<string, unknown>,
  names: Record<string, string>,
): z.output<S> {
  const r = schema.safeParse(raw);
  if (r.success) return r.data;
  const vars = [...new Set(r.error.issues.map((i) => names[String(i.path[0])] ?? String(i.path[0])))];
  throw new ConfigError(`Missing or invalid environment variables: ${vars.join(", ")}. ${HINT}`);
}

export interface LlmConfig {
  apiKey: string;
  model: string;
  baseUrl: string;
  maxTokens: number;
  timeoutMs: number;

  thinking: boolean;

  reasoningEffort: "low" | "medium" | "high";
}

const bool = z.preprocess(
  (v) => (typeof v === "string" && v.trim() !== "" ? v.trim().toLowerCase() : undefined),
  z
    .enum(["1", "true", "yes", "on", "0", "false", "no", "off"])
    .transform((v) => ["1", "true", "yes", "on"].includes(v))
    .optional(),
);

export const DEFAULT_EVREN_MODELS = ["qwen3.8-flash-next", "deepseek-v4.1-flash", "glm-5.3", "gemma-4-31b"] as const;

export function parseModelList(raw: string | undefined): string[] {
  const out: string[] = [];
  for (const part of (raw ?? "").split(",")) {
    const m = part.trim();
    if (m !== "" && !out.includes(m)) out.push(m);
  }
  return out;
}

export function loadLlmModels(env: Env = process.env): string[] {
  const chain = parseModelList(env.EVREN_MODELS);
  if (chain.length > 0) return chain;
  if (env.EVREN_MODELS?.trim())
    throw new ConfigError(`Missing or invalid environment variables: EVREN_MODELS. ${HINT}`);
  return [...DEFAULT_EVREN_MODELS];
}

export function loadLlmConfig(env: Env = process.env): LlmConfig {
  const names = {
    apiKey: "EVREN_API_KEY",
    model: "EVREN_MODELS",
    baseUrl: "EVREN_BASE_URL",
    maxTokens: "EVREN_MAX_TOKENS",
    timeoutMs: "EVREN_TIMEOUT_MS",
    thinking: "EVREN_THINKING",
    reasoningEffort: "EVREN_REASONING_EFFORT",
  };
  const schema = z.object({
    apiKey: z.string().min(1),
    model: z.string().min(1),
    baseUrl: str(),
    maxTokens: num(1),
    timeoutMs: num(120000),
    thinking: bool,
    reasoningEffort: z.preprocess((v) => (v === "" ? undefined : v), z.enum(["low", "medium", "high"]).optional()),
  });
  const d = parse(
    schema,
    {
      apiKey: env.EVREN_API_KEY || undefined,
      model: loadLlmModels(env)[0],
      baseUrl: env.EVREN_BASE_URL,
      maxTokens: env.EVREN_MAX_TOKENS,
      timeoutMs: env.EVREN_TIMEOUT_MS,
      thinking: env.EVREN_THINKING,
      reasoningEffort: env.EVREN_REASONING_EFFORT,
    },
    names,
  );
  return {
    apiKey: d.apiKey,
    model: d.model,
    baseUrl: d.baseUrl ?? "https://evren-llmapi.ssyz.org.tr/v1",
    maxTokens: d.maxTokens ?? 16384,
    timeoutMs: d.timeoutMs ?? 300000,
    thinking: d.thinking ?? false,
    reasoningEffort: d.reasoningEffort ?? "medium",
  };
}

export const TTS_VOICES = VOICES;
export type TtsVoice = VoiceId;

export interface TtsConfig {
  apiKey: string;
  baseUrl: string;
  timeoutMs: number;
  model: string;
  voice: TtsVoice;
  concurrency: number;
  sentenceGapS: number;
  timingToleranceS: number;

  maxChars: number;
}

export function loadTtsConfig(env: Env = process.env): TtsConfig {
  const names = {
    apiKey: "EVREN_API_KEY",
    baseUrl: "EVREN_BASE_URL",
    timeoutMs: "EVREN_TIMEOUT_MS",
    model: "EVREN_TTS_MODEL",
    voice: "EVREN_TTS_VOICE",
    concurrency: "EVREN_TTS_CONCURRENCY",
    sentenceGapS: "EVREN_TTS_SENTENCE_GAP_S",
    timingToleranceS: "TIMING_TOLERANCE_S",
    maxChars: "TTS_MAX_CHARS",
  };
  const schema = z.object({
    apiKey: z.string().min(1),
    baseUrl: str(),
    timeoutMs: num(1000),
    model: str(),
    voice: z.preprocess((v) => (v === "" ? undefined : v), z.enum(TTS_VOICES).optional()),
    concurrency: num(1),
    sentenceGapS: num(0),
    timingToleranceS: num(0),
    maxChars: z.preprocess(
      (v) => (v === "" || v === undefined ? undefined : Number(v)),
      z.number().int().min(1).max(4096).optional(),
    ),
  });
  const d = parse(
    schema,
    {
      apiKey: env.EVREN_API_KEY || undefined,
      baseUrl: env.EVREN_BASE_URL,
      timeoutMs: env.EVREN_TIMEOUT_MS,
      model: env.EVREN_TTS_MODEL,
      voice: env.EVREN_TTS_VOICE,
      concurrency: env.EVREN_TTS_CONCURRENCY,
      sentenceGapS: env.EVREN_TTS_SENTENCE_GAP_S,
      timingToleranceS: env.TIMING_TOLERANCE_S,
      maxChars: env.TTS_MAX_CHARS,
    },
    names,
  );
  return {
    apiKey: d.apiKey,
    baseUrl: d.baseUrl ?? "https://evren-llmapi.ssyz.org.tr/v1",
    timeoutMs: d.timeoutMs ?? 300000,
    model: d.model ?? "voxcpm2",
    voice: d.voice ?? "ece",
    concurrency: d.concurrency ?? 2,
    sentenceGapS: d.sentenceGapS ?? 0.25,
    timingToleranceS: d.timingToleranceS ?? 0.5,
    maxChars: d.maxChars ?? 800,
  };
}

export interface AppConfig {
  logDebug: boolean;
  fakeVendors: boolean;

  promptCache: boolean;

  cacheCharge: number;

  forceLanguage: "tr" | "en" | null;
}

export function loadAppConfig(env: Env = process.env): AppConfig {
  const schema = z.object({ logDebug: flag, fakeVendors: flag });
  const d = parse(
    schema,
    { logDebug: env.LOG_DEBUG, fakeVendors: env.FAKE_VENDORS },
    { logDebug: "LOG_DEBUG", fakeVendors: "FAKE_VENDORS" },
  );
  const cacheOff = ["0", "false", "no", "off"].includes((env.AKICI_PROMPT_CACHE ?? "").trim().toLowerCase());
  const charge = (env.AKICI_CACHE_CHARGE ?? "").trim();
  const forced = (env.AKICI_FORCE_LANGUAGE ?? "tr").trim().toLowerCase();
  const forceLanguage = forced === "en" ? "en" : forced === "tr" || forced === "" ? "tr" : null;
  return {
    logDebug: d.logDebug,
    fakeVendors: d.fakeVendors,
    promptCache: !cacheOff,
    cacheCharge: charge === "0" ? 0 : 1,
    forceLanguage,
  };
}

export interface GeminiConfig {
  apiKey?: string;
  model: string;
  evalModels: string[];

  timeoutMs: number;

  stallTimeoutMs: number;
  maxOutputTokens: number;

  thinkingLevel?: GeminiThinkingLevel;
}

export const GEMINI_THINKING_LEVELS = ["minimal", "low", "medium", "high"] as const;
export type GeminiThinkingLevel = (typeof GEMINI_THINKING_LEVELS)[number];

export function loadGeminiConfig(env: Env = process.env): GeminiConfig {
  const schema = z.object({
    apiKey: str(),
    model: str(),
    evalModels: str(),
    timeoutMs: num(1000),
    stallTimeoutMs: num(1000),
    maxOutputTokens: num(1),
    thinkingLevel: z.preprocess(
      (v) => (typeof v === "string" ? v.trim().toLowerCase() || undefined : v),
      z.enum(GEMINI_THINKING_LEVELS).optional(),
    ),
  });
  const d = parse(
    schema,
    {
      apiKey: env.GEMINI_API_KEY,
      model: env.GEMINI_MODEL,
      evalModels: env.GEMINI_EVAL_MODELS,
      timeoutMs: env.GEMINI_TIMEOUT_MS,
      stallTimeoutMs: env.GEMINI_STALL_TIMEOUT_MS,
      maxOutputTokens: env.GEMINI_MAX_OUTPUT_TOKENS,
      thinkingLevel: env.GEMINI_THINKING_LEVEL,
    },
    {
      apiKey: "GEMINI_API_KEY",
      model: "GEMINI_MODEL",
      evalModels: "GEMINI_EVAL_MODELS",
      timeoutMs: "GEMINI_TIMEOUT_MS",
      stallTimeoutMs: "GEMINI_STALL_TIMEOUT_MS",
      maxOutputTokens: "GEMINI_MAX_OUTPUT_TOKENS",
      thinkingLevel: "GEMINI_THINKING_LEVEL",
    },
  );
  return {
    apiKey: d.apiKey,
    model: d.model ?? "gemini-3.6-flash",
    evalModels: (d.evalModels ?? "gemini-3.6-flash,gemini-3.1-flash-lite,gemini-3.5-flash-lite,gemini-2.5-flash-lite")
      .split(",")
      .map((m) => m.trim())
      .filter((m) => m !== ""),
    timeoutMs: d.timeoutMs ?? 300000,
    stallTimeoutMs: d.stallTimeoutMs ?? 60000,
    maxOutputTokens: d.maxOutputTokens ?? 32768,
    thinkingLevel: d.thinkingLevel,
  };
}

export interface AzureTtsConfig {
  apiKey?: string;
  region?: string;
  voiceMap: Record<string, string>;
}

const DEFAULT_AZURE_VOICES: Record<string, string> = {
  ece: "tr-TR-EmelNeural",
  deniz: "tr-TR-AhmetNeural",
  emre: "tr-TR-AhmetNeural",
  kaan: "tr-TR-AhmetNeural",
};

const jsonStringMap = z.preprocess((v) => {
  if (v === undefined || v === "") return undefined;
  if (typeof v !== "string") return v;
  try {
    return JSON.parse(v) as unknown;
  } catch {
    return null;
  }
}, z.record(z.string(), z.string()).optional());

export function loadAzureTtsConfig(env: Env = process.env): AzureTtsConfig {
  const schema = z.object({ apiKey: str(), region: str(), voiceMap: jsonStringMap });
  const d = parse(
    schema,
    { apiKey: env.AZURE_TTS_KEY, region: env.AZURE_TTS_REGION, voiceMap: env.AZURE_TTS_VOICE_MAP },
    { apiKey: "AZURE_TTS_KEY", region: "AZURE_TTS_REGION", voiceMap: "AZURE_TTS_VOICE_MAP" },
  );
  return { apiKey: d.apiKey, region: d.region, voiceMap: d.voiceMap ?? { ...DEFAULT_AZURE_VOICES } };
}

export interface ProviderTimeouts {
  firstTokenTimeoutMs: number;

  contentStartTimeoutMs: number;

  minCharsPerSec: number;

  slowCheckAfterMs: number;

  stallTimeoutMs: number;
}

export interface RouterConfig extends ProviderTimeouts {
  evren: ProviderTimeouts;

  jobBudgetMs: number;

  breakerCooldownMs: number;
}

export function loadRouterConfig(
  env: Env = process.env,
  warn: (message: string) => void = (m) => console.warn(m),
): RouterConfig {
  const schema = z.object({
    first: num(1),
    minChars: num(0),
    minTokens: num(0),
    after: num(0),
    stall: num(0),
    cooldown: num(0),
    evrenFirst: num(1),
    contentStart: num(0),
    evrenContentStart: num(0),
    evrenMinChars: num(0),
    evrenAfter: num(0),
    evrenStall: num(0),
    budget: num(0),
  });
  const d = parse(
    schema,
    {
      first: env.LLM_FIRST_TOKEN_TIMEOUT_MS,
      minChars: env.LLM_MIN_CHARS_PER_SEC,
      minTokens: env.LLM_MIN_TOKENS_PER_SEC,
      after: env.LLM_SLOW_CHECK_AFTER_MS,
      stall: env.LLM_STALL_TIMEOUT_MS,
      cooldown: env.GEMINI_BREAKER_COOLDOWN_MS,
      evrenFirst: env.LLM_EVREN_FIRST_TOKEN_TIMEOUT_MS,
      contentStart: env.LLM_CONTENT_START_TIMEOUT_MS,
      evrenContentStart: env.LLM_EVREN_CONTENT_START_TIMEOUT_MS,
      evrenMinChars: env.LLM_EVREN_MIN_CHARS_PER_SEC,
      evrenAfter: env.LLM_EVREN_SLOW_CHECK_AFTER_MS,
      evrenStall: env.LLM_EVREN_STALL_TIMEOUT_MS,
      budget: env.LLM_JOB_BUDGET_MS,
    },
    {
      first: "LLM_FIRST_TOKEN_TIMEOUT_MS",
      minChars: "LLM_MIN_CHARS_PER_SEC",
      minTokens: "LLM_MIN_TOKENS_PER_SEC",
      after: "LLM_SLOW_CHECK_AFTER_MS",
      stall: "LLM_STALL_TIMEOUT_MS",
      cooldown: "GEMINI_BREAKER_COOLDOWN_MS",
      evrenFirst: "LLM_EVREN_FIRST_TOKEN_TIMEOUT_MS",
      contentStart: "LLM_CONTENT_START_TIMEOUT_MS",
      evrenContentStart: "LLM_EVREN_CONTENT_START_TIMEOUT_MS",
      evrenMinChars: "LLM_EVREN_MIN_CHARS_PER_SEC",
      evrenAfter: "LLM_EVREN_SLOW_CHECK_AFTER_MS",
      evrenStall: "LLM_EVREN_STALL_TIMEOUT_MS",
      budget: "LLM_JOB_BUDGET_MS",
    },
  );
  let minCharsPerSec = d.minChars ?? 8;
  if (d.minTokens !== undefined) {
    if (d.minChars === undefined) minCharsPerSec = d.minTokens * 4;
    warn(
      d.minChars === undefined
        ? "LLM_MIN_TOKENS_PER_SEC is deprecated; use LLM_MIN_CHARS_PER_SEC (chars/s, = tokens/s x 4)."
        : "LLM_MIN_TOKENS_PER_SEC is deprecated and ignored because LLM_MIN_CHARS_PER_SEC is set.",
    );
  }
  return {
    firstTokenTimeoutMs: d.first ?? 60000,
    contentStartTimeoutMs: d.contentStart ?? 90000,
    minCharsPerSec,
    slowCheckAfterMs: d.after ?? 15000,
    stallTimeoutMs: d.stall ?? 120000,
    evren: {
      firstTokenTimeoutMs: d.evrenFirst ?? 120000,
      contentStartTimeoutMs: d.evrenContentStart ?? 240000,
      minCharsPerSec: d.evrenMinChars ?? 0,
      slowCheckAfterMs: d.evrenAfter ?? 15000,
      stallTimeoutMs: d.evrenStall ?? 180000,
    },
    jobBudgetMs: d.budget ?? 900000,
    breakerCooldownMs: d.cooldown ?? 60000,
  };
}

export interface LimitsConfig {
  spendCapUsdDaily: number;

  spendCapCrDaily?: number;
  jobCostReserveUsd: number;
  jobConcurrency: number;
  jobQueueMax: number;
  ttsConcurrency: number;
  evrenConcurrency: number;
  evrenInteractiveReserve: number;
  pricingFile: string;
}

export function loadLimitsConfig(env: Env = process.env): LimitsConfig {
  const schema = z.object({
    capUsd: num(0),
    capCr: num(0),
    reserve: num(0),
    jobs: num(1),
    queue: num(0),
    tts: num(1),
    evren: z.preprocess(
      (v) => (v === "" || v === undefined ? undefined : Number(v)),
      z.number().int().min(1).optional(),
    ),
    interactive: z.preprocess(
      (v) => (v === "" || v === undefined ? undefined : Number(v)),
      z.number().int().min(0).optional(),
    ),
    pricing: str(),
  });
  const d = parse(
    schema,
    {
      capUsd: env.SPEND_CAP_USD_DAILY,
      capCr: env.SPEND_CAP_CR_DAILY,
      reserve: env.JOB_COST_RESERVE_USD,
      jobs: env.JOB_CONCURRENCY,
      queue: env.JOB_QUEUE_MAX,
      tts: env.TTS_CONCURRENCY,
      evren: env.EVREN_CONCURRENCY,
      interactive: env.EVREN_INTERACTIVE_RESERVE,
      pricing: env.PRICING_FILE,
    },
    {
      capUsd: "SPEND_CAP_USD_DAILY",
      capCr: "SPEND_CAP_CR_DAILY",
      reserve: "JOB_COST_RESERVE_USD",
      jobs: "JOB_CONCURRENCY",
      queue: "JOB_QUEUE_MAX",
      tts: "TTS_CONCURRENCY",
      evren: "EVREN_CONCURRENCY",
      interactive: "EVREN_INTERACTIVE_RESERVE",
      pricing: "PRICING_FILE",
    },
  );
  const evrenConcurrency = d.evren ?? 8;
  const evrenInteractiveReserve = d.interactive ?? 1;
  if (evrenInteractiveReserve >= evrenConcurrency) {
    throw new ConfigError(
      `EVREN_INTERACTIVE_RESERVE (${evrenInteractiveReserve}) must be below EVREN_CONCURRENCY (${evrenConcurrency}).`,
    );
  }
  return {
    spendCapUsdDaily: d.capUsd ?? 2,
    spendCapCrDaily: d.capCr,
    jobCostReserveUsd: d.reserve ?? 0.1,
    jobConcurrency: d.jobs ?? 4,
    jobQueueMax: d.queue ?? 20,
    ttsConcurrency: d.tts ?? 8,
    evrenConcurrency,
    evrenInteractiveReserve,
    pricingFile: d.pricing ?? "config/pricing.json",
  };
}

export interface ServerConfig {
  port: number;
  publicBaseUrl?: string;

  dataDir: string;
  nodeEnv: "development" | "production" | "test";
}

export function loadServerConfig(env: Env = process.env): ServerConfig {
  const schema = z.object({
    port: z.preprocess(
      (v) => (v === "" || v === undefined ? undefined : Number(v)),
      z.number().int().min(1).max(65535).optional(),
    ),
    apiPort: z.preprocess(
      (v) => (v === "" || v === undefined ? undefined : Number(v)),
      z.number().int().min(1).max(65535).optional(),
    ),
    publicBaseUrl: z.preprocess((v) => (v === "" ? undefined : v), z.url().optional()),
    dataDir: str(),
    nodeEnv: z.preprocess((v) => (v === "" ? undefined : v), z.enum(["development", "production", "test"]).optional()),
  });
  const d = parse(
    schema,
    {
      port: env.PORT,
      apiPort: env.API_PORT,
      publicBaseUrl: env.PUBLIC_BASE_URL,
      dataDir: env.DATA_DIR,
      nodeEnv: env.NODE_ENV,
    },
    { port: "PORT", apiPort: "API_PORT", publicBaseUrl: "PUBLIC_BASE_URL", dataDir: "DATA_DIR", nodeEnv: "NODE_ENV" },
  );
  const nodeEnv = d.nodeEnv ?? "development";
  return {
    port: d.apiPort ?? d.port ?? (nodeEnv === "production" ? 3000 : DEV_API_PORT),
    publicBaseUrl: d.publicBaseUrl?.replace(/\/+$/, ""),
    dataDir: d.dataDir ?? "out",
    nodeEnv,
  };
}

export interface CorsConfig {
  allowedOrigins: string[];

  apiPublicOrigin?: string;
}

function strictOrigin(raw: string, name: string, requireTls = false): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError(`Invalid origin in ${name}. ${HINT}`);
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.origin === "null") {
    throw new ConfigError(`Invalid origin in ${name}. ${HINT}`);
  }
  if (requireTls && url.protocol === "http:" && !isLocalHost(raw)) {
    throw new ConfigError(`${name} must use https in production, except for localhost. ${HINT}`);
  }
  return url.origin;
}

export function loadCorsConfig(env: Env = process.env): CorsConfig {
  const production = env.NODE_ENV === "production";
  const allowedOrigins = [
    ...new Set(csv(env.CORS_ALLOWED_ORIGINS).map((o) => strictOrigin(o, "CORS_ALLOWED_ORIGINS", production))),
  ];
  const api = env.API_PUBLIC_ORIGIN?.trim();
  return { allowedOrigins, apiPublicOrigin: api ? strictOrigin(api, "API_PUBLIC_ORIGIN") : undefined };
}

export interface DbConfig {
  databaseUrl?: string;

  pgliteMemory: boolean;

  pgliteDir: string;
  poolMax: number;

  ssl: boolean;
}

function isLocalHost(url: string): boolean {
  try {
    const h = new URL(url).hostname;
    return h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "[::1]" || h === "";
  } catch {
    return false;
  }
}

export function loadDbConfig(env: Env = process.env): DbConfig {
  const schema = z.object({
    url: z.preprocess(
      (v) => (v === "" ? undefined : v),
      z
        .string()
        .refine((v) => /^postgres(ql)?:\/\//.test(v))
        .optional(),
    ),
    memory: flag,
    poolMax: num(1),
    ssl: z.preprocess((v) => (v === "" ? undefined : v), z.enum(["auto", "true", "false"]).optional()),
  });
  const d = parse(
    schema,
    { url: env.DATABASE_URL, memory: env.PGLITE_MEMORY, poolMax: env.PG_POOL_MAX, ssl: env.DATABASE_SSL },
    { url: "DATABASE_URL", memory: "PGLITE_MEMORY", poolMax: "PG_POOL_MAX", ssl: "DATABASE_SSL" },
  );

  if (d.url) {
    try {
      const pw = decodeURIComponent(new URL(d.url).password);
      if (pw) registerSecret(pw);
    } catch {}
  }
  const mode = d.ssl ?? "auto";
  const ssl = mode === "auto" ? d.url !== undefined && !isLocalHost(d.url) : mode === "true";
  const dataDir = loadServerConfig(env).dataDir;
  return {
    databaseUrl: d.url,
    pgliteMemory: d.memory,
    pgliteDir: `${dataDir.replace(/\/+$/, "")}/pglite`,
    poolMax: d.poolMax ?? 5,
    ssl,
  };
}

export type StorageConfig =
  | { driver: "local"; dir: string; publicPrefix: string }
  | {
      driver: "r2";
      accountId: string;
      accessKeyId: string;
      secretAccessKey: string;
      publicBucket: string;
      privateBucket: string;
      cdnBaseUrl: string;
    };

export function loadStorageConfig(env: Env = process.env): StorageConfig {
  const names = {
    driver: "STORAGE_DRIVER",
    accountId: "R2_ACCOUNT_ID",
    accessKeyId: "R2_ACCESS_KEY_ID",
    secretAccessKey: "R2_SECRET_ACCESS_KEY",
    publicBucket: "R2_PUBLIC_BUCKET",
    privateBucket: "R2_PRIVATE_BUCKET",
    cdnBaseUrl: "CDN_BASE_URL",
  };
  const driverSchema = z.object({
    driver: z.preprocess((v) => (v === "" ? undefined : v), z.enum(["local", "r2"]).optional()),
  });
  const { driver } = parse(driverSchema, { driver: env.STORAGE_DRIVER }, names);
  if (driver !== "r2") {
    const dataDir = loadServerConfig(env).dataDir.replace(/\/+$/, "");
    return { driver: "local", dir: `${dataDir}/storage`, publicPrefix: "/files" };
  }
  const schema = z.object({
    accountId: z.string().min(1),
    accessKeyId: z.string().min(1),
    secretAccessKey: z.string().min(1),
    publicBucket: z.string().min(1),
    privateBucket: z.string().min(1),
    cdnBaseUrl: z.url(),
  });
  const d = parse(
    schema,
    {
      accountId: env.R2_ACCOUNT_ID || undefined,
      accessKeyId: env.R2_ACCESS_KEY_ID || undefined,
      secretAccessKey: env.R2_SECRET_ACCESS_KEY || undefined,
      publicBucket: env.R2_PUBLIC_BUCKET || undefined,
      privateBucket: env.R2_PRIVATE_BUCKET || undefined,
      cdnBaseUrl: env.CDN_BASE_URL || undefined,
    },
    names,
  );
  registerSecret(d.secretAccessKey);
  return { driver: "r2", ...d, cdnBaseUrl: d.cdnBaseUrl.replace(/\/+$/, "") };
}

export interface QuotaConfig {
  daily: number;
}

export function loadQuotaConfig(env: Env = process.env): QuotaConfig {
  const schema = z.object({ daily: num(0) });
  const d = parse(schema, { daily: env.QUOTA_DAILY }, { daily: "QUOTA_DAILY" });
  return { daily: d.daily ?? 3 };
}

export const DEFAULT_CAPACITY_RETRY_BUDGET_MS = 120_000;

export function loadCapacityRetryBudgetMs(env: Env = process.env): number {
  const schema = z.object({ budget: num(0) });
  const d = parse(schema, { budget: env.EVREN_CAPACITY_RETRY_BUDGET_MS }, { budget: "EVREN_CAPACITY_RETRY_BUDGET_MS" });
  return d.budget ?? DEFAULT_CAPACITY_RETRY_BUDGET_MS;
}

export interface AudioConfig {
  format: "mp3" | "opus";
  bitrateKbps: number;
  transcodeConcurrency: number;
}

export function loadAudioConfig(env: Env = process.env): AudioConfig {
  const schema = z.object({
    format: z.preprocess((v) => (v === "" ? undefined : v), z.enum(["mp3", "opus"]).optional()),
    bitrate: num(8),
    concurrency: num(1),
  });
  const d = parse(
    schema,
    { format: env.AUDIO_FORMAT, bitrate: env.AUDIO_BITRATE_KBPS, concurrency: env.TRANSCODE_CONCURRENCY },
    { format: "AUDIO_FORMAT", bitrate: "AUDIO_BITRATE_KBPS", concurrency: "TRANSCODE_CONCURRENCY" },
  );
  return { format: d.format ?? "mp3", bitrateKbps: d.bitrate ?? 64, transcodeConcurrency: d.concurrency ?? 1 };
}

export interface SseConfig {
  keepAliveMs: number;

  maxConnections: number;

  maxPerIp: number;
}

export function loadSseConfig(env: Env = process.env): SseConfig {
  const d = parse(
    z.object({ ms: num(1000), max: num(1), perIp: num(1) }),
    { ms: env.SSE_KEEPALIVE_MS, max: env.SSE_MAX_CONNECTIONS, perIp: env.SSE_MAX_PER_IP },
    { ms: "SSE_KEEPALIVE_MS", max: "SSE_MAX_CONNECTIONS", perIp: "SSE_MAX_PER_IP" },
  );
  return { keepAliveMs: d.ms ?? 20000, maxConnections: d.max ?? 200, maxPerIp: d.perIp ?? 10 };
}

export function loadRecoveryStaleMs(env: Env = process.env): number {
  const d = parse(z.object({ ms: num(0) }), { ms: env.RECOVERY_STALE_MS }, { ms: "RECOVERY_STALE_MS" });
  return d.ms ?? 45_000;
}

export function maskSecret(s: string): string {
  return s.slice(0, 6) + "…";
}

export interface AuthConfig {
  clerkSecretKey?: string;
  clerkPublishableKey?: string;

  clerkJwtKey?: string;

  clerkFrontendApi?: string;
  authorizedParties: string[];
  adminUserIds: string[];
  termsVersion: string;

  fake: boolean;
}

function csv(v: string | undefined): string[] {
  return (v ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter((x) => x !== "");
}

function normalizeHost(v: string | undefined): string | undefined {
  if (!v) return undefined;
  const host = v
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/.*$/, "");
  return /^[A-Za-z0-9.-]+(:\d+)?$/.test(host) ? host.toLowerCase() : undefined;
}

export function clerkHostFromPublishableKey(pk: string | undefined): string | undefined {
  const m = /^pk_(?:test|live)_([A-Za-z0-9+/=_-]+)$/.exec(pk ?? "");
  if (!m?.[1]) return undefined;
  const decoded = Buffer.from(m[1], "base64").toString("utf8");
  return decoded.endsWith("$") ? normalizeHost(decoded.slice(0, -1)) : undefined;
}

export function loadAllowFakeAuth(env: Env = process.env): boolean {
  return parse(z.object({ v: flag }), { v: env.ALLOW_FAKE_AUTH }, { v: "ALLOW_FAKE_AUTH" }).v;
}

function originOf(v: string | undefined): string | undefined {
  if (!v) return undefined;
  try {
    return new URL(v).origin;
  } catch {
    return undefined;
  }
}

const authMode = z.preprocess(
  (v) => (typeof v === "string" && v.trim() !== "" ? v.trim().toLowerCase() : undefined),
  z.enum(["fake", "clerk"]).optional(),
);

export function loadFakeAuth(env: Env = process.env): boolean {
  const d = parse(
    z.object({ mode: authMode, vendors: flag }),
    { mode: env.AUTH_MODE, vendors: env.FAKE_VENDORS },
    { mode: "AUTH_MODE", vendors: "FAKE_VENDORS" },
  );
  return d.mode === undefined ? d.vendors : d.mode === "fake";
}

function authorizedPartiesOf(raw: string | undefined, env: Env): string[] {
  const listed = csv(raw);
  if (listed.length > 0) return listed;
  const production = env.NODE_ENV === "production" && !loadFakeAuth(env);
  const origin = production ? originOf(env.PUBLIC_BASE_URL) : undefined;
  return origin ? [origin] : [];
}

export function loadAuthConfig(env: Env = process.env): AuthConfig {
  const names = {
    secret: "CLERK_SECRET_KEY",
    pub: "CLERK_PUBLISHABLE_KEY",
    jwtKey: "CLERK_JWT_KEY",
    frontendApi: "CLERK_FRONTEND_API",
    parties: "CLERK_AUTHORIZED_PARTIES",
    admins: "ADMIN_USER_IDS",
    terms: "TERMS_VERSION",
  };
  const d = parse(
    z.object({
      secret: tstr(),
      pub: tstr(),
      jwtKey: tstr(),
      frontendApi: tstr(),
      parties: tstr(),
      admins: tstr(),
      terms: tstr(),
    }),
    {
      secret: env.CLERK_SECRET_KEY,
      pub:
        env.CLERK_PUBLISHABLE_KEY?.trim() ||
        env.VITE_CLERK_PUBLISHABLE_KEY?.trim() ||
        env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY?.trim(),
      jwtKey: env.CLERK_JWT_KEY,
      frontendApi: env.CLERK_FRONTEND_API,
      parties: env.CLERK_AUTHORIZED_PARTIES,
      admins: env.ADMIN_USER_IDS,
      terms: env.TERMS_VERSION,
    },
    names,
  );
  if (d.secret) registerSecret(d.secret);
  if (d.jwtKey) registerSecret(d.jwtKey);
  return {
    clerkSecretKey: d.secret,
    clerkPublishableKey: d.pub,
    clerkJwtKey: d.jwtKey,
    clerkFrontendApi: normalizeHost(d.frontendApi) ?? clerkHostFromPublishableKey(d.pub),
    authorizedParties: authorizedPartiesOf(d.parties, env),
    adminUserIds: csv(d.admins),
    termsVersion: d.terms ?? "2026-12-v2",
    fake: loadFakeAuth(env),
  };
}

export function assertAuthConfigForProduction(
  auth: AuthConfig,
  nodeEnv: ServerConfig["nodeEnv"],
  abuse: Pick<AbuseConfig, "turnstileSecretKey" | "turnstileSiteKey">,
): void {
  if (nodeEnv !== "production") return;
  if (auth.fake) return;
  const missing: string[] = [];
  if (!auth.clerkSecretKey) missing.push("CLERK_SECRET_KEY");
  if (!auth.clerkPublishableKey) missing.push("CLERK_PUBLISHABLE_KEY");

  if (auth.authorizedParties.length === 0) missing.push("CLERK_AUTHORIZED_PARTIES (or PUBLIC_BASE_URL)");
  if (!abuse.turnstileSecretKey) missing.push("TURNSTILE_SECRET_KEY");
  if (!abuse.turnstileSiteKey) missing.push("TURNSTILE_SITE_KEY");
  if (missing.length > 0) {
    throw new ConfigError(`Production requires environment variables: ${missing.join(", ")}. ${HINT}`);
  }
}

export interface AbuseConfig {
  rateLimitPerIpPerMin: number;
  rateLimitJobsPerIpPerHour: number;

  rateLimitJobsPerUserPerHour: number;

  reportPerUserPerHour: number;

  feedbackPerUserPerHour: number;

  cacheVoicePerUserPerHour: number;

  galleryPerIpPerMinute: number;
  turnstileSecretKey?: string;
  turnstileSiteKey?: string;

  turnstileFailOpen: boolean;

  turnstileDisabled: boolean;
}

export function resolveTurnstileFailOpen(env: Env = process.env): boolean {
  const d = parse(
    z.object({ failOpen: bool }),
    { failOpen: env.TURNSTILE_FAIL_OPEN },
    { failOpen: "TURNSTILE_FAIL_OPEN" },
  );
  return d.failOpen ?? env.NODE_ENV !== "production";
}

export function loadAbuseConfig(env: Env = process.env): AbuseConfig {
  const d = parse(
    z.object({
      perMin: num(1),
      perHour: num(1),
      perUserHour: num(1),
      report: num(1),
      feedback: num(1),
      cacheVoice: num(1),
      gallery: num(1),
      secret: tstr(),
      site: tstr(),
      disabled: flag,
    }),
    {
      perMin: env.RATE_LIMIT_PER_IP_PER_MIN,
      perHour: env.RATE_LIMIT_JOBS_PER_IP_PER_HOUR,
      perUserHour: env.RATE_LIMIT_JOBS_PER_USER_PER_HOUR,
      report: env.REPORT_PER_USER_PER_HOUR,
      feedback: env.FEEDBACK_PER_USER_PER_HOUR,
      cacheVoice: env.CACHE_VOICE_PER_USER_PER_HOUR,
      gallery: env.GALLERY_PER_IP_PER_MINUTE,
      secret: env.TURNSTILE_SECRET_KEY,
      site: env.TURNSTILE_SITE_KEY?.trim() || env.VITE_TURNSTILE_SITE_KEY,
      disabled: env.DISABLE_TURNSTILE,
    },
    {
      perMin: "RATE_LIMIT_PER_IP_PER_MIN",
      perHour: "RATE_LIMIT_JOBS_PER_IP_PER_HOUR",
      perUserHour: "RATE_LIMIT_JOBS_PER_USER_PER_HOUR",
      report: "REPORT_PER_USER_PER_HOUR",
      feedback: "FEEDBACK_PER_USER_PER_HOUR",
      cacheVoice: "CACHE_VOICE_PER_USER_PER_HOUR",
      gallery: "GALLERY_PER_IP_PER_MINUTE",
      secret: "TURNSTILE_SECRET_KEY",
      site: "TURNSTILE_SITE_KEY",
      disabled: "DISABLE_TURNSTILE",
    },
  );
  if (d.disabled && (env.NODE_ENV === "production" || env.DYNO?.trim() || env.HEROKU_APP_NAME?.trim())) {
    throw new ConfigError("DISABLE_TURNSTILE=1 is a dev-only flag and is not allowed in production or on Heroku.");
  }
  if (d.disabled && env.CLERK_SECRET_KEY?.trim().startsWith("sk_live_")) {
    throw new ConfigError("DISABLE_TURNSTILE=1 is a dev-only flag and is not allowed with a live Clerk secret key.");
  }
  if (d.secret) registerSecret(d.secret);
  return {
    rateLimitPerIpPerMin: d.perMin ?? 10,
    rateLimitJobsPerIpPerHour: d.perHour ?? 20,
    rateLimitJobsPerUserPerHour: d.perUserHour ?? 10,
    reportPerUserPerHour: d.report ?? 10,
    feedbackPerUserPerHour: d.feedback ?? 30,
    cacheVoicePerUserPerHour: d.cacheVoice ?? 10,
    galleryPerIpPerMinute: d.gallery ?? 120,
    turnstileSecretKey: d.secret,
    turnstileSiteKey: d.site,
    turnstileFailOpen: resolveTurnstileFailOpen(env),
    turnstileDisabled: d.disabled,
  };
}

export interface ModerationConfig {
  model: string;
  timeoutMs: number;
  enabled: boolean;

  failClosed: boolean;
}

export function loadModerationConfig(env: Env = process.env): ModerationConfig {
  const d = parse(
    z.object({ model: str(), timeoutMs: num(1), enabled: bool, failClosed: bool }),
    {
      model: env.EVREN_MODERATION_MODEL,
      timeoutMs: env.MODERATION_TIMEOUT_MS,
      enabled: env.MODERATION_ENABLED,
      failClosed: env.MODERATION_FAIL_CLOSED,
    },
    {
      model: "EVREN_MODERATION_MODEL",
      timeoutMs: "MODERATION_TIMEOUT_MS",
      enabled: "MODERATION_ENABLED",
      failClosed: "MODERATION_FAIL_CLOSED",
    },
  );
  return {
    model: d.model ?? "qwen3-guard-4b",
    timeoutMs: d.timeoutMs ?? 15000,
    enabled: d.enabled ?? true,
    failClosed:
      d.failClosed ?? Boolean(env.NODE_ENV === "production" || env.DYNO?.trim() || env.HEROKU_APP_NAME?.trim()),
  };
}

export interface IntentConfig {
  router: "evren" | "off";
  model: string;
  timeoutMs: number;
  minConfidence: number;
}

export const DEFAULT_INTENT_MODEL = "clef";

export function loadIntentConfig(env: Env = process.env): IntentConfig {
  const d = parse(
    z.object({
      router: z.preprocess((v) => (v === "" ? undefined : v), z.enum(["evren", "off"]).optional()),
      model: str(),
      timeoutMs: num(1),
      minConfidence: num(0),
    }),
    {
      router: env.INTENT_ROUTER,
      model: env.INTENT_MODEL,
      timeoutMs: env.INTENT_TIMEOUT_MS,
      minConfidence: env.INTENT_MIN_CONFIDENCE,
    },
    {
      router: "INTENT_ROUTER",
      model: "INTENT_MODEL",
      timeoutMs: "INTENT_TIMEOUT_MS",
      minConfidence: "INTENT_MIN_CONFIDENCE",
    },
  );
  if (d.minConfidence !== undefined && d.minConfidence > 1) {
    throw new ConfigError(`Missing or invalid environment variables: INTENT_MIN_CONFIDENCE. ${HINT}`);
  }
  return {
    router: d.router ?? "evren",
    model: d.model ?? DEFAULT_INTENT_MODEL,
    timeoutMs: d.timeoutMs ?? 4000,
    minConfidence: d.minConfidence ?? 0.35,
  };
}
