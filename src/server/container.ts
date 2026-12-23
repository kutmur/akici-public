import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { sql } from "drizzle-orm";
import type { TtsEngine } from "./tts/engine";
import type { Authenticator } from "../core/ports/auth";
import type { Moderator, RateLimiter } from "../core/ports/abuse";
import type { AuditLog } from "../core/ports/audit";
import type { CreditLedger } from "../core/ports/credit-ledger";
import type { UserStore } from "../core/ports/users";
import type { JobStore } from "../core/ports/job-store";
import type { CreditAdmin } from "../core/ports/credit-admin";
import type { QuotaService } from "../core/ports/quota";
import type { StoragePort } from "../core/ports/storage";
import type { FeedbackStore } from "../core/ports/feedback";
import type { ReportStore } from "../core/ports/reports";
import { ConfigError, ProviderUnavailableError } from "../core/errors";
import { PriorityLimiter } from "../core/priority-limiter";
import { Semaphore } from "../core/semaphore";
import type {
  ArtifactStore,
  Clock,
  CostRecorder,
  JobRepository,
  JobRuntime,
  LlmClient,
  LlmProviderId,
  Logger,
  PricingTable,
  SpendLedger,
} from "../core/ports";
import { createGeminiClient } from "./adapters/gemini";
import { createAzureSpeechClient } from "./adapters/azure/speech";
import { llmCircuitBreaker } from "./llm/circuit-breaker";
import { LlmRouter, type RouterProvider } from "./llm/router";
import { loadPricingTable } from "./pricing/table";
import { redact, registerSecret } from "./redact";
import { createAzureTtsEngine } from "./tts/azure-engine";
import { createLimitedTtsClient } from "./tts/limited-client";
import { FakeGeminiClient, parseFakeGeminiBehavior } from "./fakes/fake-gemini";
import { createEvrenClient } from "./adapters/evren/client";
import { createEvrenSpeechClient } from "./adapters/evren/speech";
import { checkModerationModel, createEvrenModerator } from "./adapters/evren/moderation";
import { createDisabledModerator } from "./abuse/moderation";
import { createMemoryRateLimiter, type DisposableRateLimiter } from "./abuse/rate-limit";
import { createTurnstileVerifier, turnstileHostnames, type ConfiguredTurnstileVerifier } from "./abuse/turnstile";
import { selectAuthenticator } from "./auth/select";
import { FakeModerator } from "./fakes/fake-moderation";
import { FakeIntentDecider } from "./fakes/fake-intent";
import { createEvrenDecider, type IntentDecider } from "./adapters/evren/decision";
import {
  createEvrenQuotaReader,
  sharedDailyQuotaWatch,
  unconfiguredQuotaReader,
  type EvrenQuotaReader,
} from "./adapters/evren/quota";
import { createFakeQuotaReader } from "./fakes/fake-quota";
import { createIntentRouter, createOffIntentRouter, type IntentRouter } from "./intent/router";
import { FakeTurnstileVerifier } from "./fakes/fake-turnstile";
import { PgUserStore } from "./db/adapters/users";
import { systemClock } from "./adapters/clock";
import { FsArtifactStore } from "./adapters/fs/artifact-store";
import { createLogger } from "./adapters/log";
import { assertTrustProxyOnHeroku } from "./http/util";
import { resolveVoiceDir } from "./http/voice-static";
import {
  assertAuthConfigForProduction,
  loadAbuseConfig,
  loadAllowFakeAuth,
  loadAppConfig,
  loadAuthConfig,
  loadIntentConfig,
  loadModerationConfig,
  loadAudioConfig,
  loadAzureTtsConfig,
  loadDbConfig,
  loadGeminiConfig,
  loadLimitsConfig,
  loadCapacityRetryBudgetMs,
  loadLlmConfig,
  loadLlmModels,
  DEFAULT_EVREN_MODELS,
  loadQuotaConfig,
  loadRouterConfig,
  loadServerConfig,
  loadCorsConfig,
  loadStorageConfig,
  loadTtsConfig,
  type AbuseConfig,
  type AuthConfig,
  type LimitsConfig,
} from "./config";
import { selectTranscoder } from "./audio/select";
import type { Transcoder } from "./audio/transcode";
import { createDb, type DbHandle } from "./db/client";
import { runAllMigrations, runMigrations } from "./db/migrate";
import { PgJobStore } from "./db/adapters/job-store";
import { PgCreditAdmin } from "./db/adapters/credit-admin";
import { QuotaCreditLedger, PgQuotaService } from "./db/adapters/quota";
import { PgFeedbackStore } from "./db/adapters/feedback-store";
import { PgAuditLog } from "./db/adapters/audit-log";
import { PgReportStore } from "./db/adapters/report-store";
import { createContentGate, type ContentGate } from "./moderation/gate";
import { createModerationSweeper, type ModerationSweeper } from "./moderation/sweeper";
import { PgSpendLedger } from "./db/adapters/spend-ledger";
import { publishJob } from "./publish/publish";
import { ARTIFACT_FILES, createArtifactVisibility, type ArtifactVisibility } from "./publish/visibility";
import { persistingRepository, JobWriteThrough } from "./jobs/write-through";
import { keepsCreditOnFailure, refundWithRetry } from "./refund-policy";
import { loadLivenessConfig, recoverJobs, type RecoverySummary } from "./recovery";
import { createStorage } from "./storage";
import { FailingSceneChecker } from "./fakes/fake-scene-checker";
import { FakeLlmClient, brokenXml, parseFailStage } from "./fakes/fake-llm";
import { FakeTtsEngine } from "./fakes/fake-tts";
import { EvrenTtsEngine } from "./tts/evren-engine";
import { InMemoryJobRepository } from "./jobs/repository";
import { PipelineOrchestrator, type JobPublisher } from "./pipeline/orchestrator";
import { AssembleStage } from "./pipeline/stages/assemble";
import { GenerateStage } from "./pipeline/stages/generate";
import { PlaywrightSceneChecker } from "./pipeline/stages/scene-checker";
import { SynthesizeStage } from "./pipeline/stages/synthesize";
import { ValidateStage } from "./pipeline/stages/validate";
import {
  buildCatalog,
  isExplicitEvren,
  isKnownModel,
  orderProviders,
  providerOfModel,
  type ModelCatalog,
} from "./llm/catalog";
import { cacheVersionFor } from "../core/model-key";
import { VerifyStage } from "./pipeline/stages/verify";
import { noopSceneChecker, type SceneChecker } from "./pipeline/types";

export interface Container {
  repository: JobRepository;
  orchestrator: PipelineOrchestrator;
  artifacts: ArtifactStore;
  logger: Logger;
  ledger: CreditLedger;
  cache: { enabled: boolean; charge: number };
  limits: LimitsConfig;
  pricing: PricingTable;
  spend: SpendLedger;

  systemLlmConfigured: boolean;
  llmCatalog: ModelCatalog;
  evrenQuota: EvrenQuotaReader;

  llmFactory: (runtime: JobRuntime, cost: CostRecorder, log?: Logger) => LlmClient;
  db: DbHandle;
  jobStore: JobStore;
  storage: StoragePort;
  quota: QuotaService;
  creditAdmin: CreditAdmin;
  reports: ReportStore;
  audit: AuditLog;
  feedback: FeedbackStore;

  sweeper: ModerationSweeper;
  contentGate: ContentGate;
  artifactVisibility: ArtifactVisibility;
  users: UserStore;
  authenticator: Authenticator;
  auth: AuthConfig;
  abuse: AbuseConfig;

  rateLimiters: {
    perMin: RateLimiter;
    perHour: RateLimiter;
    jobsPerUser: RateLimiter;

    report: RateLimiter;
    feedback: RateLimiter;

    cacheVoice: RateLimiter;

    gallery: RateLimiter;
  };

  turnstile?: ConfiguredTurnstileVerifier;
  moderator: Moderator;
  intent: IntentRouter;
  evrenLimiter: PriorityLimiter;

  moderationFailClosed: boolean;

  skipSettlement?(id: string): void;

  dbHealthy(): Promise<boolean>;

  recover(): Promise<RecoverySummary>;

  heartbeatNow(): Promise<void>;

  close(opts?: { drainTimeoutMs?: number }): Promise<{ drained: boolean }>;
}

export interface ContainerOverrides {
  logger?: Logger;
  clock?: Clock;
  llm?: LlmClient;
  engine?: TtsEngine;
  sceneChecker?: SceneChecker;

  outDir?: string;

  voiceDir?: string;

  baseUrl?: string;
  ledger?: CreditLedger;
  maxConcurrent?: number;
  maxQueued?: number;

  llmFactory?: (runtime: JobRuntime, cost: CostRecorder, log?: Logger) => LlmClient;

  fallbackEngine?: TtsEngine;
  spend?: SpendLedger;
  pricing?: PricingTable;

  fakeDelayScale?: number;

  db?: DbHandle;
  storage?: StoragePort;

  authenticator?: Authenticator;
  turnstile?: ConfiguredTurnstileVerifier;
  moderator?: Moderator;
  intent?: IntentRouter;

  transcoder?: Transcoder;
  evrenQuota?: EvrenQuotaReader;
  evrenLimiter?: PriorityLimiter;
}

const ABORT_GRACE_MS = 5_000;
const INTERACTIVE_PERMIT_WAIT_MS = 10_000;
const CHAIN_RETRY_ATTEMPTS = 2;
const MAX_SETTLEMENT_SKIPS = 1000;

function fallbackModelList(env: NodeJS.ProcessEnv): string[] {
  try {
    return loadLlmModels(env);
  } catch {
    return [...DEFAULT_EVREN_MODELS];
  }
}

async function withTimeout(task: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<false>((r) => {
    timer = setTimeout(() => r(false), ms);
  });
  try {
    return await Promise.race([
      task.then(
        () => true,
        () => true,
      ),
      expired,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function assertDurableInProduction(env: NodeJS.ProcessEnv, fakeVendors: boolean, overrides: ContainerOverrides): void {
  if (loadServerConfig(env).nodeEnv !== "production" || fakeVendors || env.ALLOW_EPHEMERAL === "1") return;
  const missing: string[] = [];
  if (overrides.storage === undefined && loadStorageConfig(env).driver === "local") missing.push("STORAGE_DRIVER=r2");
  if (overrides.db === undefined && !loadDbConfig(env).databaseUrl) missing.push("DATABASE_URL");
  if (missing.length > 0) {
    throw new ConfigError(
      `Production needs durable storage: set ${missing.join(" and ")}, or set ALLOW_EPHEMERAL=1 to run without them.`,
    );
  }
}

function configuredVendors(
  env: NodeJS.ProcessEnv,
  known: { gemini: boolean; moderation: boolean; turnstile: boolean; clerk: boolean },
): string {
  let evren = false;
  try {
    loadLlmConfig(env);
    evren = true;
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
  }
  const azure = loadAzureTtsConfig(env);
  const on: Record<string, boolean> = {
    gemini: known.gemini,
    evren,
    azure: Boolean(azure.apiKey && azure.region),
    moderation: known.moderation,
    turnstile: known.turnstile,
    clerk: known.clerk,
  };
  return Object.entries(on)
    .map(([name, yes]) => `${name}=${yes ? "on" : "off"}`)
    .join(" ");
}

function assertHerokuSafe(env: NodeJS.ProcessEnv, fakeVendors: boolean): void {
  if (!env.DYNO?.trim() && !env.HEROKU_APP_NAME?.trim()) return;
  if (fakeVendors) throw new ConfigError("FAKE_VENDORS=1 is not allowed on Heroku.");
  assertTrustProxyOnHeroku(env);
}

export async function createContainer(
  env: NodeJS.ProcessEnv = process.env,
  overrides: ContainerOverrides = {},
): Promise<Container> {
  const app = loadAppConfig(env);
  assertHerokuSafe(env, app.fakeVendors);
  assertDurableInProduction(env, app.fakeVendors, overrides);

  for (const name of ["GEMINI_API_KEY", "EVREN_API_KEY", "AZURE_TTS_KEY"]) {
    const v = env[name]?.trim();
    if (v) registerSecret(v);
  }
  const clock = overrides.clock ?? systemClock;
  const logger = overrides.logger ?? createLogger();
  const serverConfig = loadServerConfig(env);
  const authConfig = loadAuthConfig(env);
  const abuseConfig = loadAbuseConfig(env);
  assertAuthConfigForProduction(authConfig, serverConfig.nodeEnv, abuseConfig);
  const dataDir = resolve(process.cwd(), serverConfig.dataDir);
  const outDir = overrides.outDir ?? join(dataDir, "work", "jobs");
  const artifacts = new FsArtifactStore(outDir, logger);
  const voiceDir = overrides.voiceDir ?? resolveVoiceDir(process.cwd(), app.fakeVendors);

  const limits = loadLimitsConfig(env);
  const routerConfig = loadRouterConfig(env);
  const gemini = loadGeminiConfig(env);
  const pricing = overrides.pricing ?? loadPricingTable(resolve(process.cwd(), limits.pricingFile), logger);
  const evrenLimiter =
    overrides.evrenLimiter ??
    new PriorityLimiter(limits.evrenConcurrency, { interactiveReserve: limits.evrenInteractiveReserve });
  const pipelinePermits = evrenLimiter.lane("pipeline");
  const interactivePermits = evrenLimiter.lane("interactive", { maxWaitMs: INTERACTIVE_PERMIT_WAIT_MS });
  if (limits.jobConcurrency >= evrenLimiter.max) {
    logger.warn("config.concurrency", {
      reason: "JOB_CONCURRENCY is at or above EVREN_CONCURRENCY; jobs will wait for EVREN permits",
      jobConcurrency: limits.jobConcurrency,
      evrenConcurrency: evrenLimiter.max,
    });
  }
  const llmLog = logger.child({ component: "llm" });
  const unavailable: LlmClient = {
    complete: async () => {
      throw new ProviderUnavailableError();
    },
  };
  const route = (providers: RouterProvider[], cost: CostRecorder, log: Logger = llmLog): LlmClient =>
    providers.length === 0
      ? unavailable
      : new LlmRouter({
          providers,
          config: routerConfig,
          clock,
          cost,
          logger: log,
          breaker: llmCircuitBreaker,
        });

  const catalogRef: { current?: ModelCatalog } = {};
  const pickProviders = (
    providers: RouterProvider[],
    runtime: JobRuntime,
    exact: boolean,
    log: Logger | undefined,
  ): RouterProvider[] => {
    const out = orderProviders(providers, catalogRef.current!, {
      requestedModel: runtime.requestedModel,
      geminiCapped: runtime.geminiCapped,
      exact,
    });
    if (out.skippedGemini) (log ?? llmLog).info("llm.gemini_capped", { requested: runtime.requestedModel ?? "none" });
    return out.providers;
  };

  let llmFactory = overrides.llmFactory;
  if (!llmFactory && overrides.llm) {
    const fixed = overrides.llm;
    llmFactory = () => fixed;
  }
  let llm = overrides.llm;
  let fallbackEngine = overrides.fallbackEngine;
  let engine = overrides.engine;
  let sceneChecker = overrides.sceneChecker;
  let timingToleranceS: number | undefined;
  let forceSynthesis = false;
  let systemLlmConfigured = true;
  let realEvrenModels: string[] | undefined;

  if (app.fakeVendors) {
    const failStage = parseFailStage(env.FAKE_FAIL_STAGE);
    const scale = overrides.fakeDelayScale ?? 1;
    const sleeper: Pick<Clock, "sleep"> =
      scale === 0 ? { sleep: async () => {} } : { sleep: (ms, signal) => clock.sleep(ms * scale, signal) };
    const fakeLlm = new FakeLlmClient({ sleeper, failStage });
    const geminiBehavior = failStage === "llm" ? "error" : parseFakeGeminiBehavior(env.FAKE_GEMINI);

    const xml = failStage === "validating" ? brokenXml : undefined;
    llmFactory ??= (runtime, cost, log) => {
      const ordered = pickProviders(
        [
          {
            id: "gemini",
            model: "fake-gemini",
            client: new FakeGeminiClient({ sleeper, behavior: geminiBehavior, xml }),
          },
          { id: "evren", model: "fake-evren", client: fakeLlm },
        ],
        runtime,
        false,
        log,
      );
      return route(ordered, cost, log);
    };
    llm ??= fakeLlm;

    forceSynthesis = failStage === "tts";
    engine ??= new FakeTtsEngine({ sleeper, failTts: failStage === "tts" });
    if (failStage === "verifying") sceneChecker ??= new FailingSceneChecker();
    logger.warn("Running with FAKE_VENDORS: no real LLM or TTS calls are made");
  } else {
    let evrenChain: RouterProvider[] = [];
    if (env.EVREN_MODEL?.trim()) {
      logger.warn("config.evren_model_ignored", { reason: "EVREN_MODEL is ignored; use EVREN_MODELS" });
    }
    const missingPrice = (provider: LlmProviderId, model: string): void => {
      if (!pricing.hasLlmPrice(provider, model)) logger.warn("pricing.missing", { provider, model });
    };
    if (!llm) {
      try {
        const evrenConfig = loadLlmConfig(env);
        const models = loadLlmModels(env);
        evrenChain = models.map((model, i) => ({
          id: "evren",
          model,
          client: createEvrenClient({
            config: { ...evrenConfig, model },
            logger,
            clock,
            capacityBudgetMs: loadCapacityRetryBudgetMs(env),
            streamIdleTimeoutMs: routerConfig.evren.stallTimeoutMs,
            permits: pipelinePermits,
            ...(i < models.length - 1 ? { maxAttempts: CHAIN_RETRY_ATTEMPTS } : {}),
          }),
        }));
        llm = evrenChain[0]!.client;
        for (const model of models) missingPrice("evren", model);
        logger.info("llm.chain", { evren: models.join(",") });
      } catch (e) {
        if (!(e instanceof ConfigError)) throw e;
        evrenChain = [];
        if (env.EVREN_API_KEY?.trim()) {
          logger.error("llm.evren_config_invalid", { error: e.message.slice(0, 300) });
        }
      }
    }
    realEvrenModels = evrenChain.map((p) => p.model);

    missingPrice("gemini", gemini.model);
    systemLlmConfigured = Boolean(overrides.llmFactory) || Boolean(gemini.apiKey) || llm !== undefined;
    llmFactory ??= (runtime, cost, log) => {
      const providers: RouterProvider[] = [];
      if (gemini.apiKey) {
        const client = createGeminiClient({
          apiKey: gemini.apiKey,
          model: gemini.model,
          timeoutMs: gemini.timeoutMs,
          stallTimeoutMs: gemini.stallTimeoutMs,
          maxOutputTokens: gemini.maxOutputTokens,
          thinkingLevel: gemini.thinkingLevel,
          logger: log ?? llmLog,
          clock,
        });
        providers.push({ id: "gemini", model: gemini.model, client });
      }
      providers.push(...evrenChain);
      return route(pickProviders(providers, runtime, true, log), cost, log);
    };
    if (!engine) {
      const tts = loadTtsConfig(env);
      timingToleranceS = tts.timingToleranceS;
      if (!pricing.hasTtsPrice("evren", "voxcpm2"))
        logger.warn("pricing.missing", { provider: "evren", model: "voxcpm2" });
      const client = createEvrenSpeechClient({
        config: tts,
        logger,
        clock,
        capacityBudgetMs: loadCapacityRetryBudgetMs(env),
        permits: pipelinePermits,
      });
      const azure = loadAzureTtsConfig(env);
      if (azure.apiKey && azure.region && !fallbackEngine) {
        if (!pricing.hasTtsPrice("azure", "azure"))
          logger.warn("pricing.missing", { provider: "azure", model: "azure" });
        const azureClient = createLimitedTtsClient(
          createAzureSpeechClient({
            apiKey: azure.apiKey,
            region: azure.region,
            voiceMap: azure.voiceMap,
            clock,
            logger: logger.child({ component: "azure-tts" }),
          }),
          new Semaphore(limits.ttsConcurrency),
        );
        fallbackEngine = createAzureTtsEngine(azureClient, {
          voiceMap: azure.voiceMap,
          voice: tts.voice,
          concurrency: 1,
          sentenceGapS: tts.sentenceGapS,
          logger: logger.child({ component: "azure-tts" }),
        });
      }
      engine = new EvrenTtsEngine(client, {
        voice: tts.voice,
        concurrency: tts.concurrency,
        sentenceGapS: tts.sentenceGapS,
        maxChars: tts.maxChars,
        logger: logger.child({ component: "evren-tts" }),
      });
    }
  }

  let evrenQuota = overrides.evrenQuota;
  if (!evrenQuota && app.fakeVendors) evrenQuota = createFakeQuotaReader(clock);
  if (!evrenQuota) {
    try {
      const c = loadLlmConfig(env);
      evrenQuota = createEvrenQuotaReader({
        target: { baseUrl: c.baseUrl, apiKey: c.apiKey },
        clock,
        logger,
        watch: sharedDailyQuotaWatch(clock),
      });
    } catch (e) {
      if (!(e instanceof ConfigError)) throw e;
      evrenQuota = unconfiguredQuotaReader;
    }
  }

  const injected = Boolean(app.fakeVendors || overrides.llmFactory || overrides.llm);
  const llmCatalog = buildCatalog({
    geminiModel: injected || gemini.apiKey ? gemini.model : null,
    evrenModels: realEvrenModels && realEvrenModels.length > 0 ? realEvrenModels : fallbackModelList(env),
    evrenAvailable: injected || (realEvrenModels?.length ?? 0) > 0,
  });

  catalogRef.current = llmCatalog;

  const authenticator =
    overrides.authenticator ??
    selectAuthenticator(
      authConfig,
      {
        nodeEnv: serverConfig.nodeEnv,
        allowFakeAuth: loadAllowFakeAuth(env),
        onHeroku: Boolean(env.DYNO?.trim() || env.HEROKU_APP_NAME?.trim()),
      },
      logger.child({ component: "auth" }),
    );

  const perMinLimiter: DisposableRateLimiter = createMemoryRateLimiter({
    limit: abuseConfig.rateLimitPerIpPerMin,
    windowMs: 60_000,
    clock,
  });
  const perHourLimiter: DisposableRateLimiter = createMemoryRateLimiter({
    limit: abuseConfig.rateLimitJobsPerIpPerHour,
    windowMs: 3_600_000,
    clock,
  });
  const jobsPerUserLimiter: DisposableRateLimiter = createMemoryRateLimiter({
    limit: abuseConfig.rateLimitJobsPerUserPerHour,
    windowMs: 3_600_000,
    clock,
  });
  const reportLimiter = createMemoryRateLimiter({
    limit: abuseConfig.reportPerUserPerHour,
    windowMs: 3_600_000,
    clock,
  });
  const feedbackLimiter = createMemoryRateLimiter({
    limit: abuseConfig.feedbackPerUserPerHour,
    windowMs: 3_600_000,
    clock,
  });
  const cacheVoiceLimiter = createMemoryRateLimiter({
    limit: abuseConfig.cacheVoicePerUserPerHour,
    windowMs: 3_600_000,
    clock,
  });
  const galleryLimiter = createMemoryRateLimiter({
    limit: abuseConfig.galleryPerIpPerMinute,
    windowMs: 60_000,
    clock,
  });
  let turnstile: ConfiguredTurnstileVerifier | undefined = overrides.turnstile;
  if (!turnstile) {
    if (abuseConfig.turnstileDisabled) {
      logger.warn("turnstile.disabled", { reason: "DISABLE_TURNSTILE=1 (dev only); the human check is skipped" });
    } else if (app.fakeVendors) {
      const fakeTurnstile = new FakeTurnstileVerifier();
      turnstile = { failOpen: abuseConfig.turnstileFailOpen, verify: (t) => fakeTurnstile.verify(t) };
    } else if (abuseConfig.turnstileSecretKey) {
      turnstile = createTurnstileVerifier({
        secretKey: abuseConfig.turnstileSecretKey,
        failOpen: abuseConfig.turnstileFailOpen,
        hostnames: turnstileHostnames(
          serverConfig.publicBaseUrl,
          serverConfig.nodeEnv === "production",
          loadCorsConfig(env).allowedOrigins,
        ),
        logger: logger.child({ component: "turnstile" }),
      });
    } else {
      logger.warn("turnstile.disabled", { reason: "TURNSTILE_SECRET_KEY is not set; the human check is skipped" });
    }
  }
  const moderationConfig = loadModerationConfig(env);
  let moderator: Moderator | undefined = overrides.moderator;
  let gateModerator: Moderator | undefined;
  let moderationMode = "overridden";
  if (!moderator) {
    if (app.fakeVendors) {
      moderator = new FakeModerator();
      moderationMode = "fake";
    } else if (!moderationConfig.enabled) {
      logger.warn("moderation.disabled", { reason: "MODERATION_ENABLED is off; prompts are not screened" });
      moderationMode = "disabled (MODERATION_ENABLED off)";
    } else {
      try {
        const evrenConfig = loadLlmConfig(env);
        const moderationLog = logger.child({ component: "moderation" });
        const moderatorFor = (permits: typeof interactivePermits): Moderator =>
          createEvrenModerator({
            config: evrenConfig,
            model: moderationConfig.model,
            timeoutMs: moderationConfig.timeoutMs,
            logger: moderationLog,
            clock,
            permits,
          });
        moderator = moderatorFor(interactivePermits);
        gateModerator = moderatorFor(pipelinePermits);
        moderationMode = "evren";

        void checkModerationModel({ config: evrenConfig, model: moderationConfig.model, logger: moderationLog });
      } catch (e) {
        if (!(e instanceof ConfigError)) throw e;
        logger.warn("moderation.disabled", { reason: "EVREN is not configured; prompts are not screened" });
        moderationMode = "disabled (EVREN not configured)";
      }
    }
    moderator ??= createDisabledModerator({ production: serverConfig.nodeEnv === "production" });
  }
  logger.info("moderation.mode", {
    mode: moderationMode,
    onUnavailable: moderationConfig.failClosed ? "fail-closed (503)" : "fail-open (allow)",
  });
  const intentConfig = loadIntentConfig(env);
  let intent: IntentRouter | undefined = overrides.intent;
  if (!intent) {
    const intentLog = logger.child({ component: "intent" });
    let decider: IntentDecider | undefined;
    if (intentConfig.router === "off") {
      logger.info("intent.mode", { mode: "off (INTENT_ROUTER=off)" });
    } else if (app.fakeVendors) {
      decider = new FakeIntentDecider();
      logger.info("intent.mode", { mode: "fake" });
    } else {
      try {
        decider = createEvrenDecider({
          config: loadLlmConfig(env),
          model: intentConfig.model,
          timeoutMs: intentConfig.timeoutMs,
          logger: intentLog,
          clock,
          permits: interactivePermits,
        });
        logger.info("intent.mode", { mode: "evren", model: intentConfig.model });
      } catch (e) {
        if (!(e instanceof ConfigError)) throw e;
        logger.info("intent.mode", { mode: "off (EVREN not configured)" });
      }
    }
    intent = decider
      ? createIntentRouter({
          decider,
          timeoutMs: intentConfig.timeoutMs,
          minConfidence: intentConfig.minConfidence,
          logger: intentLog,
          clock,
        })
      : createOffIntentRouter();
  }
  sceneChecker ??=
    env.SCENE_CHECK === "1" && overrides.baseUrl
      ? new PlaywrightSceneChecker({ baseUrl: overrides.baseUrl })
      : noopSceneChecker;

  const ownsDb = overrides.db === undefined;
  const dbConfig = loadDbConfig(env);

  if (app.fakeVendors && !dbConfig.databaseUrl) dbConfig.pgliteMemory = true;
  const storage = overrides.storage ?? createStorage(loadStorageConfig(env), { logger });
  const audio = loadAudioConfig(env);
  const transcoder =
    overrides.transcoder ??
    (await selectTranscoder({ fakeVendors: app.fakeVendors, nodeEnv: serverConfig.nodeEnv, audio, logger }));
  const db =
    overrides.db ??
    (await createDb(dbConfig, { logger: logger.child({ component: "db" }), nodeEnv: serverConfig.nodeEnv }));
  try {
    if (ownsDb && db.driver === "pglite") await runAllMigrations(db);
    else if (ownsDb && env.RUN_MIGRATIONS_ON_BOOT === "1") await runMigrations(db);
  } catch (e) {
    await db.close().catch(() => {});
    throw e;
  }
  logger.info("preflight.summary", {
    fakeVendors: app.fakeVendors,
    db: db.driver === "pg" ? "postgres" : dbConfig.pgliteMemory ? "pglite (memory)" : "pglite (disk)",
    transcoder: transcoder.ext === "wav" ? "passthrough" : `ffmpeg (${transcoder.ext})`,
    vendors: configuredVendors(env, {
      gemini: Boolean(gemini.apiKey),
      moderation: moderationMode === "evren" || moderationMode === "fake" || moderationMode === "overridden",
      turnstile: turnstile !== undefined,
      clerk: Boolean(authConfig.clerkSecretKey),
    }),
  });
  const jobStore = new PgJobStore(db.db, logger.child({ component: "job-store" }));
  const writer = new JobWriteThrough(jobStore, logger.child({ component: "job-store" }));

  const users = new PgUserStore(db.db);
  const reports = new PgReportStore(db.db);
  const audit = new PgAuditLog(db.db);
  const feedback = new PgFeedbackStore(db.db);
  const artifactVisibility = createArtifactVisibility({ storage, store: jobStore, users, logger });
  const contentGate = createContentGate({
    store: jobStore,
    artifacts: artifactVisibility,
    moderator: gateModerator ?? moderator,
    reports,
    logger: logger.child({ component: "moderation-gate" }),
    clock,
  });
  const sweeper = createModerationSweeper({
    store: jobStore,
    gate: contentGate,
    artifacts: artifactVisibility,
    logger: logger.child({ component: "moderation-sweep" }),
  });
  const quotaConfig = loadQuotaConfig(env);
  const quota = new PgQuotaService(db.db, quotaConfig, clock);
  const creditAdmin = new PgCreditAdmin(db.db, quotaConfig, clock);
  const ledger = overrides.ledger ?? new QuotaCreditLedger(quota);
  const spend: SpendLedger =
    overrides.spend ??
    new PgSpendLedger({
      db: db.db,
      capUsd: limits.spendCapUsdDaily,
      capCr: limits.spendCapCrDaily,
      clock,
    });

  const baseRepository = new InMemoryJobRepository(clock);
  const liveness = loadLivenessConfig(env);
  const staleMs = liveness.staleMs;
  const persisted = persistingRepository(baseRepository, writer);

  const settlementSkips = new Set<string>();
  const skipSettlement = (id: string): void => {
    settlementSkips.add(id);
    if (settlementSkips.size > MAX_SETTLEMENT_SKIPS) {
      const oldest = settlementSkips.values().next().value;
      if (oldest !== undefined) settlementSkips.delete(oldest);
    }
  };

  const settleFailedJob = async (id: string, cancelled: boolean): Promise<void> => {
    if (settlementSkips.delete(id)) {
      logger.info("credit.settlement_skipped", { jobId: id, reason: "settled_by_handler" });
      return;
    }
    try {
      if (cancelled) {
        await writer.flush(id);
        const stored = await jobStore.get(id);
        if (!stored) {
          logger.error("credit.refund_undecided", { jobId: id, reason: "job_not_persisted" });
          return;
        }
        if (keepsCreditOnFailure(stored)) {
          logger.info("credit.refund_skipped", { jobId: id, reason: "provider_spend" });
          return;
        }
      }
      await refundWithRetry(ledger, id, logger);
    } catch (e) {
      logger.error("credit.refund_failed", { jobId: id, error: e instanceof Error ? e.name : "unknown" });
    }
  };

  const repository: JobRepository = {
    ...persisted,
    update: (id, patch) => {
      const job = persisted.update(id, patch);
      if (job.status === "failed") {
        void settleFailedJob(id, job.error?.code === "cancelled");
      }
      return job;
    },
  };

  const publishOnly = async (req: Parameters<JobPublisher>[0]): ReturnType<JobPublisher> => {
    const prefix = `jobs/${req.jobId}/`;
    try {
      const res = await publishJob({
        jobId: req.jobId,
        storage,
        transcoder,
        explainerXml: req.xml,
        manifest: { version: 1, entries: req.entries },
        voiceDir,
        signal: req.signal,
        logger: req.log,
        durationS: req.durationS,
      });
      if (req.signal.aborted) throw req.signal.reason;
      return { artifactPrefix: res.artifactPrefix, durationS: res.durationS };
    } catch (e) {
      await storage.deletePrefix(prefix, "public").catch(() => 0);
      for (const file of ARTIFACT_FILES) await storage.deletePrefix(`${prefix}${file}`, "private").catch(() => 0);
      throw e;
    }
  };

  const publisher: JobPublisher = Object.assign(publishOnly, {
    discard: async (jobId: string): Promise<void> => {
      await storage.deletePrefix(`jobs/${jobId}/`, "public");
      for (const file of ARTIFACT_FILES) await storage.deletePrefix(`jobs/${jobId}/${file}`, "private");
    },
  });
  const traceSink = async (jobId: string, file: string): Promise<void> => {
    await storage.put(`jobs/${jobId}/trace.jsonl`, new Uint8Array(await readFile(file)), {
      contentType: "application/x-ndjson",
      visibility: "private",
    });
  };

  const orchestrator = new PipelineOrchestrator({
    repository,
    logger,
    artifacts,
    maxConcurrent: overrides.maxConcurrent ?? limits.jobConcurrency,
    clock,
    pricing,
    spend,
    llmFactory,
    cacheKeyFor: (model, mode) =>
      isKnownModel(llmCatalog, model) ? cacheVersionFor(model, llmCatalog.gemini?.id, mode) : undefined,
    maxQueued: overrides.maxQueued ?? limits.jobQueueMax,
    persistence: {
      insert: (job, meta) => writer.insert(job, meta),
      update: (id, patch) => {
        writer.update(id, patch);
      },
      flush: (id) => writer.flush(id),
    },
    publisher,
    traceSink,
    onReady: async (jobId) => {
      try {
        await contentGate.evaluateById(jobId);
      } catch (e) {
        logger.warn("moderation.gate_failed", { jobId, error: e instanceof Error ? redact(e.message) : "unknown" });
      }
    },
    loadCachedExplainer: async (source) => {
      if (!source.artifactPrefix) throw new Error("cached explainer has no artifact prefix");
      const bytes = await artifactVisibility.read(source.artifactPrefix, "explainer.xml");
      if (!bytes) throw new Error("cached explainer.xml is missing");
      return new TextDecoder().decode(bytes);
    },
    stages: {
      generate: new GenerateStage(llm, clock, app.forceLanguage),
      validate: new ValidateStage(llm),
      synthesize: new SynthesizeStage({
        artifacts,
        engine,
        fallbackEngine,
        logger,
        voiceDir,
        timingToleranceS,
        force: forceSynthesis,
      }),
      assemble: new AssembleStage(),
      verify: new VerifyStage({ artifacts, voiceDir, sceneChecker, timingToleranceS }),
    },
  });
  let closing: Promise<{ drained: boolean }> | undefined;
  let recovering: Promise<RecoverySummary> | undefined;
  let recoveryTimer: NodeJS.Timeout | undefined;
  let heartbeatTimer: NodeJS.Timeout | undefined;
  let beating: Promise<void> | undefined;
  const runRecovery = (): Promise<RecoverySummary> =>
    recoverJobs({
      jobStore,
      repository,
      orchestrator,
      spend,
      ledger,
      reserveUsd: limits.jobCostReserveUsd,
      fallbackAvailable: llmCatalog.evrenAvailable,
      needsGemini: (requestedModel) => !isExplicitEvren(llmCatalog, requestedModel),
      isGeminiModel: (requestedModel) =>
        requestedModel !== undefined && providerOfModel(llmCatalog, requestedModel) === "gemini",
      logger,
      staleMs,
      now: () => clock.now(),
    });

  const guardedRecovery = (): Promise<RecoverySummary> => {
    recovering ??= runRecovery().finally(() => {
      recovering = undefined;
    });
    return recovering;
  };

  const beat = (): Promise<void> => {
    beating ??= (async () => {
      const ids = repository
        .list()
        .filter((j) => j.status !== "ready" && j.status !== "failed")
        .map((j) => j.id);
      const updated = await jobStore.heartbeat(ids, new Date(clock.now()));
      if (updated >= ids.length) return;
      for (const id of await jobStore.claimedElsewhere(ids)) {
        const local = repository.get(id);
        if (!local || local.status === "ready" || local.status === "failed") continue;
        if (orchestrator.cancel(id)) logger.warn("heartbeat.claimed_elsewhere", { jobId: id });
      }
    })()
      .catch((e: unknown) =>
        logger.warn("heartbeat.failed", { error: e instanceof Error ? redact(e.message) : "unknown" }),
      )
      .finally(() => {
        beating = undefined;
      });
    return beating;
  };
  if (liveness.heartbeatIntervalMs > 0) {
    heartbeatTimer = setInterval(() => void beat(), liveness.heartbeatIntervalMs);
    heartbeatTimer.unref();
  }
  const startRecoveryTicks = (): void => {
    if (recoveryTimer || closing || staleMs <= 0 || liveness.recoveryIntervalMs <= 0) return;
    recoveryTimer = setInterval(() => {
      if (closing) return;
      guardedRecovery().catch((e: unknown) =>
        logger.warn("recovery.tick_failed", { error: e instanceof Error ? redact(e.message) : "unknown" }),
      );
    }, liveness.recoveryIntervalMs);
    recoveryTimer.unref();
  };
  return {
    repository,
    orchestrator,
    artifacts,
    logger,
    ledger,
    cache: { enabled: app.promptCache, charge: app.cacheCharge },
    limits,
    pricing,
    spend,
    systemLlmConfigured,
    llmCatalog,
    evrenQuota,
    llmFactory: llmFactory ?? (() => unavailable),
    db,
    jobStore,
    storage,
    quota,
    creditAdmin,
    reports,
    audit,
    feedback,
    sweeper,
    contentGate,
    artifactVisibility,
    users,
    authenticator,
    auth: authConfig,
    abuse: abuseConfig,
    rateLimiters: {
      perMin: perMinLimiter,
      perHour: perHourLimiter,
      jobsPerUser: jobsPerUserLimiter,
      report: reportLimiter,
      feedback: feedbackLimiter,
      cacheVoice: cacheVoiceLimiter,
      gallery: galleryLimiter,
    },
    turnstile,
    moderator,
    intent,
    evrenLimiter,
    moderationFailClosed: moderationConfig.failClosed,
    skipSettlement,
    async dbHealthy() {
      try {
        await db.db.execute(sql`select 1`);
        return true;
      } catch {
        return false;
      }
    },
    heartbeatNow: () => beat(),
    async recover() {
      const summary = await guardedRecovery();

      startRecoveryTicks();
      return summary;
    },
    close(opts = {}) {
      closing ??= (async () => {
        clearInterval(recoveryTimer);
        recoveryTimer = undefined;
        await sweeper.stop().catch((e: unknown) => logger.warn("sweeper.stop_failed", { error: String(e) }));
        orchestrator.close();
        let timer: NodeJS.Timeout | undefined;
        const timeout = new Promise<false>((r) => {
          if (opts.drainTimeoutMs !== undefined) timer = setTimeout(() => r(false), opts.drainTimeoutMs);
        });
        const drained = await Promise.race([orchestrator.drain().then(() => true as const), timeout]);
        clearTimeout(timer);
        if (!drained) {
          const aborted = orchestrator.abortRunning();
          logger.warn("shutdown.jobs_aborted", { count: aborted });
          if (!(await withTimeout(orchestrator.drain(), ABORT_GRACE_MS))) logger.warn("shutdown.abort_timeout");
        }
        clearInterval(heartbeatTimer);
        heartbeatTimer = undefined;
        await beating;
        await recovering?.catch(() => undefined);

        if (!(await withTimeout(writer.flush(), ABORT_GRACE_MS))) logger.warn("shutdown.flush_timeout");
        baseRepository.dispose();
        perMinLimiter.dispose();
        perHourLimiter.dispose();
        jobsPerUserLimiter.dispose();
        reportLimiter.dispose();
        feedbackLimiter.dispose();
        cacheVoiceLimiter.dispose();
        galleryLimiter.dispose();
        if (ownsDb) await db.close().catch((e: unknown) => logger.warn("db.close_failed", { error: String(e) }));
        return { drained };
      })();
      return closing;
    },
  };
}
