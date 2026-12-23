import { describe, expect, it, vi } from "vitest";
import { ConfigError } from "../../src/core/errors";
import {
  loadAppConfig,
  loadAudioConfig,
  loadAzureTtsConfig,
  loadCorsConfig,
  loadDbConfig,
  loadGeminiConfig,
  loadIntentConfig,
  loadLimitsConfig,
  DEFAULT_EVREN_MODELS,
  loadLlmConfig,
  loadLlmModels,
  loadModerationConfig,
  loadCapacityRetryBudgetMs,
  loadQuotaConfig,
  loadRouterConfig,
  loadServerConfig,
  loadSseConfig,
  loadStorageConfig,
  loadTtsConfig,
  maskSecret,
} from "../../src/server/config";

describe("EVREN model chain", () => {
  it("defaults to qwen, deepseek, glm, then gemma", () => {
    expect(loadLlmModels({})).toEqual(["qwen3.8-flash-next", "deepseek-v4.1-flash", "glm-5.3", "gemma-4-31b"]);
    expect([...DEFAULT_EVREN_MODELS]).toEqual(loadLlmModels({}));
  });
  it("parses EVREN_MODELS, trimming and dropping blanks and duplicates", () => {
    expect(loadLlmModels({ EVREN_MODELS: " a , b,,a ,c " })).toEqual(["a", "b", "c"]);
  });
  it("ignores the legacy EVREN_MODEL", () => {
    expect([...DEFAULT_EVREN_MODELS]).toEqual(loadLlmModels({ EVREN_MODEL: "solo" }));
    expect([...DEFAULT_EVREN_MODELS]).toEqual(loadLlmModels({ EVREN_MODEL: "solo", EVREN_MODELS: "" }));
  });
  it("lets EVREN_MODELS win over EVREN_MODEL", () => {
    expect(loadLlmModels({ EVREN_MODEL: "solo", EVREN_MODELS: "x,y" })).toEqual(["x", "y"]);
  });
  it("rejects a list with only separators", () => {
    expect(() => loadLlmModels({ EVREN_MODELS: " , ," })).toThrow(/EVREN_MODELS/);
  });
  it("uses the first model as the primary config model", () => {
    expect(loadLlmConfig({ EVREN_API_KEY: "k", EVREN_MODELS: "x,y" }).model).toBe("x");
    expect(loadLlmConfig({ EVREN_API_KEY: "k", EVREN_MODEL: "solo" }).model).toBe("qwen3.8-flash-next");
    expect(loadLlmConfig({ EVREN_API_KEY: "k" }).model).toBe("qwen3.8-flash-next");
  });
});

describe("loadLlmConfig", () => {
  it("lists missing names without values", () => {
    try {
      loadLlmConfig({ EVREN_TIMEOUT_MS: "5" });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      const m = (e as Error).message;
      expect(m).toContain("EVREN_API_KEY");
      expect(m).toContain("EVREN_TIMEOUT_MS");
      expect(m).not.toContain("=5");
      expect(m).toContain(".env.example");
    }
  });
  it("applies defaults", () => {
    expect(loadLlmConfig({ EVREN_API_KEY: "k", EVREN_MODELS: "m" })).toEqual({
      apiKey: "k",
      model: "m",
      baseUrl: "https://evren-llmapi.ssyz.org.tr/v1",
      maxTokens: 16384,
      timeoutMs: 300000,
      thinking: false,
      reasoningEffort: "medium",
    });
  });
  it("reads reasoning settings and rejects bad values by name only", () => {
    const base = { EVREN_API_KEY: "sekret-value", EVREN_MODEL: "m" };
    const c = loadLlmConfig({ ...base, EVREN_THINKING: "false", EVREN_REASONING_EFFORT: "high" });
    expect(c).toMatchObject({ thinking: false, reasoningEffort: "high" });
    expect(loadLlmConfig({ ...base, EVREN_THINKING: "" }).thinking).toBe(false);
    expect(loadLlmConfig({ ...base, EVREN_THINKING: "on" }).thinking).toBe(true);
    expect(() => loadLlmConfig({ ...base, EVREN_REASONING_EFFORT: "extreme" })).toThrow(/EVREN_REASONING_EFFORT/);
    expect(() => loadLlmConfig({ ...base, EVREN_THINKING: "maybe" })).toThrow(/EVREN_THINKING/);
    try {
      loadLlmConfig({ ...base, EVREN_THINKING: "maybe" });
    } catch (e) {
      expect((e as Error).message).not.toContain("maybe");
      expect((e as Error).message).not.toContain("sekret-value");
    }
  });
  it("enforces the timeout minimum", () => {
    expect(() => loadLlmConfig({ EVREN_API_KEY: "k", EVREN_MODEL: "m", EVREN_TIMEOUT_MS: "119999" })).toThrow(
      /EVREN_TIMEOUT_MS/,
    );
    expect(loadLlmConfig({ EVREN_API_KEY: "k", EVREN_MODEL: "m", EVREN_TIMEOUT_MS: "120000" }).timeoutMs).toBe(120000);
  });
  it("never leaks the secret on invalid input", () => {
    try {
      loadLlmConfig({ EVREN_API_KEY: "sekret-value", EVREN_MODEL: "m", EVREN_MAX_TOKENS: "abc" });
    } catch (e) {
      expect((e as Error).message).not.toContain("sekret-value");
      expect((e as Error).message).toContain("EVREN_MAX_TOKENS");
    }
  });
});

describe("loadTtsConfig", () => {
  it("requires the api key by name only", () => {
    expect(() => loadTtsConfig({})).toThrow(/EVREN_API_KEY/);
  });
  it("applies defaults", () => {
    const c = loadTtsConfig({ EVREN_API_KEY: "k" });
    expect(c).toMatchObject({
      model: "voxcpm2",
      voice: "ece",
      concurrency: 2,
      sentenceGapS: 0.25,
      timingToleranceS: 0.5,
      baseUrl: "https://evren-llmapi.ssyz.org.tr/v1",
      maxChars: 800,
    });
  });
  it("reads TTS_MAX_CHARS within 1..4096", () => {
    expect(loadTtsConfig({ EVREN_API_KEY: "k", TTS_MAX_CHARS: "4096" }).maxChars).toBe(4096);
    expect(() => loadTtsConfig({ EVREN_API_KEY: "k", TTS_MAX_CHARS: "4097" })).toThrow(/TTS_MAX_CHARS/);
    expect(() => loadTtsConfig({ EVREN_API_KEY: "k", TTS_MAX_CHARS: "0" })).toThrow(/TTS_MAX_CHARS/);
    expect(() => loadTtsConfig({ EVREN_API_KEY: "k", TTS_MAX_CHARS: "1.5" })).toThrow(/TTS_MAX_CHARS/);
  });
  it("accepts overrides and rejects an unknown voice without echoing the value", () => {
    expect(loadTtsConfig({ EVREN_API_KEY: "k", EVREN_TTS_VOICE: "kaan", EVREN_TTS_CONCURRENCY: "2" })).toMatchObject({
      voice: "kaan",
      concurrency: 2,
    });
    expect(() => loadTtsConfig({ EVREN_API_KEY: "k", EVREN_TTS_VOICE: "zeynep" })).toThrow(/EVREN_TTS_VOICE/);
  });
});

describe("loadAppConfig", () => {
  it("forces Turkish by default and can be turned off", () => {
    expect(loadAppConfig({}).forceLanguage).toBe("tr");
    expect(loadAppConfig({ AKICI_FORCE_LANGUAGE: "en" }).forceLanguage).toBe("en");
    expect(loadAppConfig({ AKICI_FORCE_LANGUAGE: "off" }).forceLanguage).toBeNull();
  });

  it("parses flags", () => {
    expect(loadAppConfig({})).toEqual({
      logDebug: false,
      fakeVendors: false,
      promptCache: true,
      cacheCharge: 1,
      forceLanguage: "tr",
    });
    expect(loadAppConfig({ LOG_DEBUG: "1", FAKE_VENDORS: "true" })).toEqual({
      logDebug: true,
      fakeVendors: true,
      promptCache: true,
      cacheCharge: 1,
      forceLanguage: "tr",
    });
    expect(loadAppConfig({ AKICI_PROMPT_CACHE: "0", AKICI_CACHE_CHARGE: "0" })).toMatchObject({
      promptCache: false,
      cacheCharge: 0,
    });
  });
});

describe("maskSecret", () => {
  it("keeps six chars", () => expect(maskSecret("abcdefghij")).toBe("abcdef…"));
});

describe("loadGeminiConfig", () => {
  it("applies defaults and treats the key as optional", () => {
    expect(loadGeminiConfig({})).toEqual({
      apiKey: undefined,
      model: "gemini-3.6-flash",
      evalModels: ["gemini-3.6-flash", "gemini-3.1-flash-lite", "gemini-3.5-flash-lite", "gemini-2.5-flash-lite"],
      timeoutMs: 300000,
      stallTimeoutMs: 60000,
      maxOutputTokens: 32768,
      thinkingLevel: undefined,
    });
    expect(loadGeminiConfig({ GEMINI_API_KEY: "k", GEMINI_EVAL_MODELS: "a, b" })).toMatchObject({
      apiKey: "k",
      evalModels: ["a", "b"],
    });
  });
  it("rejects an invalid value by name only", () => {
    expect(() => loadGeminiConfig({ GEMINI_TIMEOUT_MS: "abc" })).toThrow(/GEMINI_TIMEOUT_MS/);
    expect(() => loadGeminiConfig({ GEMINI_STALL_TIMEOUT_MS: "5" })).toThrow(/GEMINI_STALL_TIMEOUT_MS/);
  });
  it("reads GEMINI_THINKING_LEVEL and GEMINI_STALL_TIMEOUT_MS", () => {
    expect(loadGeminiConfig({ GEMINI_THINKING_LEVEL: "low" }).thinkingLevel).toBe("low");
    expect(loadGeminiConfig({ GEMINI_THINKING_LEVEL: " High " }).thinkingLevel).toBe("high");
    expect(loadGeminiConfig({ GEMINI_THINKING_LEVEL: "" }).thinkingLevel).toBeUndefined();
    expect(() => loadGeminiConfig({ GEMINI_THINKING_LEVEL: "max" })).toThrow(/GEMINI_THINKING_LEVEL/);
    expect(loadGeminiConfig({ GEMINI_STALL_TIMEOUT_MS: "30000" }).stallTimeoutMs).toBe(30000);
  });
});

describe("loadAzureTtsConfig", () => {
  it("applies defaults", () => {
    const c = loadAzureTtsConfig({});
    expect(c.apiKey).toBeUndefined();
    expect(c.region).toBeUndefined();
    expect(c.voiceMap).toEqual({
      ece: "tr-TR-EmelNeural",
      deniz: "tr-TR-AhmetNeural",
      emre: "tr-TR-AhmetNeural",
      kaan: "tr-TR-AhmetNeural",
    });
  });
  it("parses a custom map and rejects bad JSON without echoing it", () => {
    expect(loadAzureTtsConfig({ AZURE_TTS_VOICE_MAP: '{"ece":"x"}' }).voiceMap).toEqual({ ece: "x" });
    expect(() => loadAzureTtsConfig({ AZURE_TTS_VOICE_MAP: "{nope" })).toThrow(/AZURE_TTS_VOICE_MAP/);
    expect(() => loadAzureTtsConfig({ AZURE_TTS_VOICE_MAP: '{"ece":1}' })).toThrow(/AZURE_TTS_VOICE_MAP/);
  });
});

describe("loadRouterConfig", () => {
  it("applies defaults and validates", () => {
    const warn = vi.fn();
    expect(loadRouterConfig({}, warn)).toEqual({
      firstTokenTimeoutMs: 60000,
      contentStartTimeoutMs: 90000,
      minCharsPerSec: 8,
      slowCheckAfterMs: 15000,
      stallTimeoutMs: 120000,
      evren: {
        firstTokenTimeoutMs: 120000,
        contentStartTimeoutMs: 240000,
        minCharsPerSec: 0,
        slowCheckAfterMs: 15000,
        stallTimeoutMs: 180000,
      },
      jobBudgetMs: 900000,
      breakerCooldownMs: 60000,
    });
    expect(warn).not.toHaveBeenCalled();
    expect(() => loadRouterConfig({ LLM_MIN_CHARS_PER_SEC: "-1" })).toThrow(/LLM_MIN_CHARS_PER_SEC/);
    expect(() => loadRouterConfig({ LLM_MIN_TOKENS_PER_SEC: "-1" })).toThrow(/LLM_MIN_TOKENS_PER_SEC/);
    expect(() => loadRouterConfig({ LLM_STALL_TIMEOUT_MS: "x" })).toThrow(/LLM_STALL_TIMEOUT_MS/);
    expect(() => loadRouterConfig({ GEMINI_BREAKER_COOLDOWN_MS: "-5" })).toThrow(/GEMINI_BREAKER_COOLDOWN_MS/);
  });
  it("reads the new variables", () => {
    expect(
      loadRouterConfig({ LLM_MIN_CHARS_PER_SEC: "5", LLM_STALL_TIMEOUT_MS: "0", GEMINI_BREAKER_COOLDOWN_MS: "1000" }),
    ).toMatchObject({ minCharsPerSec: 5, stallTimeoutMs: 0, breakerCooldownMs: 1000 });
  });
  it("accepts LLM_MIN_TOKENS_PER_SEC as a deprecated alias (x4) with a warning", () => {
    const warn = vi.fn();
    expect(loadRouterConfig({ LLM_MIN_TOKENS_PER_SEC: "3" }, warn).minCharsPerSec).toBe(12);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/LLM_MIN_TOKENS_PER_SEC is deprecated/));
    const warn2 = vi.fn();
    expect(loadRouterConfig({ LLM_MIN_TOKENS_PER_SEC: "3", LLM_MIN_CHARS_PER_SEC: "6" }, warn2).minCharsPerSec).toBe(6);
    expect(warn2).toHaveBeenCalledWith(expect.stringMatching(/ignored/));
  });
});

describe("loadModerationConfig defaults", () => {
  it("uses an existing EVREN guard model id", () => {
    expect(loadModerationConfig({}).model).toBe("qwen3-guard-4b");
  });
});

describe("loadLimitsConfig", () => {
  it("applies defaults and validates", () => {
    expect(loadLimitsConfig({})).toEqual({
      spendCapUsdDaily: 2,
      spendCapCrDaily: undefined,
      jobCostReserveUsd: 0.1,
      jobConcurrency: 4,
      jobQueueMax: 20,
      ttsConcurrency: 8,
      evrenConcurrency: 8,
      evrenInteractiveReserve: 1,
      pricingFile: "config/pricing.json",
    });
    expect(loadLimitsConfig({ EVREN_CONCURRENCY: "6" }).evrenConcurrency).toBe(6);
    expect(() => loadLimitsConfig({ EVREN_CONCURRENCY: "0" })).toThrow(/EVREN_CONCURRENCY/);
    expect(() => loadLimitsConfig({ EVREN_CONCURRENCY: "2.5" })).toThrow(/EVREN_CONCURRENCY/);
    expect(loadLimitsConfig({ EVREN_INTERACTIVE_RESERVE: "0" }).evrenInteractiveReserve).toBe(0);
    expect(loadLimitsConfig({ EVREN_CONCURRENCY: "4", EVREN_INTERACTIVE_RESERVE: "3" }).evrenInteractiveReserve).toBe(
      3,
    );
    expect(() => loadLimitsConfig({ EVREN_CONCURRENCY: "4", EVREN_INTERACTIVE_RESERVE: "4" })).toThrow(
      /EVREN_INTERACTIVE_RESERVE \(4\) must be below EVREN_CONCURRENCY \(4\)/,
    );
    expect(() => loadLimitsConfig({ EVREN_CONCURRENCY: "1" })).toThrow(/EVREN_INTERACTIVE_RESERVE/);
    expect(() => loadLimitsConfig({ EVREN_INTERACTIVE_RESERVE: "-1" })).toThrow(/EVREN_INTERACTIVE_RESERVE/);
    expect(loadLimitsConfig({ SPEND_CAP_CR_DAILY: "100" }).spendCapCrDaily).toBe(100);
    expect(loadLimitsConfig({ JOB_QUEUE_MAX: "7" }).jobQueueMax).toBe(7);
    expect(() => loadLimitsConfig({ JOB_CONCURRENCY: "0" })).toThrow(/JOB_CONCURRENCY/);
  });
});

describe("phase 3 loaders", () => {
  it("server defaults and validation", () => {
    expect(loadServerConfig({})).toEqual({
      port: 8787,
      publicBaseUrl: undefined,
      dataDir: "out",
      nodeEnv: "development",
    });
    expect(
      loadServerConfig({ PUBLIC_BASE_URL: "https://a.example/", PORT: "8080", NODE_ENV: "production" }),
    ).toMatchObject({
      port: 8080,
      publicBaseUrl: "https://a.example",
      nodeEnv: "production",
    });
    expect(() => loadServerConfig({ PUBLIC_BASE_URL: "nope-secret" })).toThrow(/PUBLIC_BASE_URL/);
  });

  it("port: API_PORT wins, production defaults to 3000, development to 8787", () => {
    expect(loadServerConfig({ NODE_ENV: "production" }).port).toBe(3000);
    expect(loadServerConfig({ PORT: "4000" }).port).toBe(4000);
    expect(loadServerConfig({ PORT: "4000", API_PORT: "4100" }).port).toBe(4100);
    expect(() => loadServerConfig({ API_PORT: "0" })).toThrow(/API_PORT/);
  });

  it("cors: empty by default, normalizes origins, rejects junk", () => {
    expect(loadCorsConfig({})).toEqual({ allowedOrigins: [], apiPublicOrigin: undefined });
    expect(
      loadCorsConfig({
        CORS_ALLOWED_ORIGINS: " https://App.example/ , http://localhost:5173,https://app.example",
        API_PUBLIC_ORIGIN: "https://api.example/",
      }),
    ).toEqual({
      allowedOrigins: ["https://app.example", "http://localhost:5173"],
      apiPublicOrigin: "https://api.example",
    });
    expect(() => loadCorsConfig({ CORS_ALLOWED_ORIGINS: "*" })).toThrow(/CORS_ALLOWED_ORIGINS/);
    expect(() => loadCorsConfig({ CORS_ALLOWED_ORIGINS: "ftp://x.example" })).toThrow(/CORS_ALLOWED_ORIGINS/);
    expect(() => loadCorsConfig({ API_PUBLIC_ORIGIN: "nope" })).toThrow(/API_PUBLIC_ORIGIN/);
  });

  it("cors: production rejects http origins except localhost", () => {
    const prod = { NODE_ENV: "production" };
    expect(() => loadCorsConfig({ ...prod, CORS_ALLOWED_ORIGINS: "http://app.example.com" })).toThrow(
      /CORS_ALLOWED_ORIGINS must use https/,
    );
    expect(() => loadCorsConfig({ ...prod, CORS_ALLOWED_ORIGINS: "https://a.example,http://b.example" })).toThrow(
      /must use https/,
    );
    expect(
      loadCorsConfig({
        ...prod,
        CORS_ALLOWED_ORIGINS: "https://app.example.com,http://localhost:5173,http://127.0.0.1:5173",
      }).allowedOrigins,
    ).toEqual(["https://app.example.com", "http://localhost:5173", "http://127.0.0.1:5173"]);
    expect(
      loadCorsConfig({ NODE_ENV: "development", CORS_ALLOWED_ORIGINS: "http://app.example.com" }).allowedOrigins,
    ).toEqual(["http://app.example.com"]);
  });

  it("db: pglite by default, pg with ssl auto", () => {
    expect(loadDbConfig({})).toEqual({
      databaseUrl: undefined,
      pgliteMemory: false,
      pgliteDir: "out/pglite",
      poolMax: 5,
      ssl: false,
    });
    expect(loadDbConfig({ DATA_DIR: "/d/", PGLITE_MEMORY: "1" })).toMatchObject({
      pgliteDir: "/d/pglite",
      pgliteMemory: true,
    });
    expect(loadDbConfig({ DATABASE_URL: "postgres://u:p@localhost:5432/x" }).ssl).toBe(false);
    expect(loadDbConfig({ DATABASE_URL: "postgres://u:p@ec2-1.compute.amazonaws.com/x" }).ssl).toBe(true);
    expect(loadDbConfig({ DATABASE_URL: "postgres://u:p@h/x", DATABASE_SSL: "false" }).ssl).toBe(false);
  });

  it("db: invalid url is reported by name only", () => {
    try {
      loadDbConfig({ DATABASE_URL: "mysql://user:hunter2@h/x" });
      expect.unreachable();
    } catch (e) {
      const m = (e as Error).message;
      expect(m).toContain("DATABASE_URL");
      expect(m).not.toContain("hunter2");
    }
  });

  it("storage: local default", () => {
    expect(loadStorageConfig({ DATA_DIR: "data" })).toEqual({
      driver: "local",
      dir: "data/storage",
      publicPrefix: "/files",
    });
  });

  it("storage: r2 requires all variables, names only", () => {
    try {
      loadStorageConfig({ STORAGE_DRIVER: "r2", R2_SECRET_ACCESS_KEY: "supersecretvalue" });
      expect.unreachable();
    } catch (e) {
      const m = (e as Error).message;
      for (const n of ["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_PUBLIC_BUCKET", "R2_PRIVATE_BUCKET", "CDN_BASE_URL"]) {
        expect(m).toContain(n);
      }
      expect(m).not.toContain("R2_SECRET_ACCESS_KEY");
      expect(m).not.toContain("supersecretvalue");
    }
  });

  it("storage: r2 loads and registers the secret", () => {
    const c = loadStorageConfig({
      STORAGE_DRIVER: "r2",
      R2_ACCOUNT_ID: "a",
      R2_ACCESS_KEY_ID: "k",
      R2_SECRET_ACCESS_KEY: "s3cr3t-value-xyz",
      R2_PUBLIC_BUCKET: "pub",
      R2_PRIVATE_BUCKET: "priv",
      CDN_BASE_URL: "https://cdn.example.com/",
    });
    expect(c).toMatchObject({ driver: "r2", publicBucket: "pub", cdnBaseUrl: "https://cdn.example.com" });
    expect(() => loadStorageConfig({ STORAGE_DRIVER: "s3" })).toThrow(/STORAGE_DRIVER/);
  });

  it("capacity retry budget defaults to two minutes and is configurable", () => {
    expect(loadCapacityRetryBudgetMs({})).toBe(120_000);
    expect(loadCapacityRetryBudgetMs({ EVREN_CAPACITY_RETRY_BUDGET_MS: "45000" })).toBe(45_000);
    expect(() => loadCapacityRetryBudgetMs({ EVREN_CAPACITY_RETRY_BUDGET_MS: "x" })).toThrow(
      /EVREN_CAPACITY_RETRY_BUDGET_MS/,
    );
  });

  it("quota, audio and sse defaults", () => {
    expect(loadQuotaConfig({})).toEqual({ daily: 3 });
    expect(loadQuotaConfig({ QUOTA_DAILY: "5" }).daily).toBe(5);
    expect(loadAudioConfig({})).toEqual({ format: "mp3", bitrateKbps: 64, transcodeConcurrency: 1 });
    expect(loadAudioConfig({ AUDIO_FORMAT: "opus" }).format).toBe("opus");
    expect(() => loadAudioConfig({ AUDIO_FORMAT: "wav" })).toThrow(/AUDIO_FORMAT/);
    expect(loadSseConfig({})).toEqual({ keepAliveMs: 20000, maxConnections: 200, maxPerIp: 10 });
  });
});

describe("loadIntentConfig", () => {
  it("defaults to evren with clef, a 4 s timeout and a 0.35 floor", () => {
    expect(loadIntentConfig({})).toEqual({ router: "evren", model: "clef", timeoutMs: 4000, minConfidence: 0.35 });
  });
  it("reads and validates the env vars", () => {
    expect(
      loadIntentConfig({
        INTENT_ROUTER: "off",
        INTENT_MODEL: "laya",
        INTENT_TIMEOUT_MS: "2500",
        INTENT_MIN_CONFIDENCE: "0.5",
      }),
    ).toEqual({ router: "off", model: "laya", timeoutMs: 2500, minConfidence: 0.5 });
    expect(() => loadIntentConfig({ INTENT_ROUTER: "maybe" })).toThrow(/INTENT_ROUTER/);
    expect(() => loadIntentConfig({ INTENT_MIN_CONFIDENCE: "2" })).toThrow(/INTENT_MIN_CONFIDENCE/);
    expect(() => loadIntentConfig({ INTENT_TIMEOUT_MS: "0" })).toThrow(/INTENT_TIMEOUT_MS/);
  });
});
