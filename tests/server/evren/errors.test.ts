import { APIError } from "openai";
import { describe, expect, it } from "vitest";
import {
  CapacityExhaustedError,
  LlmCapacityExhaustedError,
  LlmExecutionUnknownError,
  LlmRateLimitedError,
  LlmRequestError,
  LlmUnavailableError,
  TtsRequestError,
} from "../../../src/core/errors";
import {
  classifyLlmError,
  reportAccountExhausted,
  toLlmError,
  toTtsError,
} from "../../../src/server/adapters/evren/errors";
import { memoryLogger } from "./helpers";

const NOW = Date.parse("2026-12-22T10:00:00Z");

function apiError(status: number, code: string, evren?: Record<string, unknown>, headers: Record<string, string> = {}) {
  return APIError.generate(
    status,
    { error: { code, message: `msg for ${code}`, ...(evren ? { evren } : {}) } },
    undefined,
    new Headers({ "x-request-id": "req-1", ...headers }),
  );
}

describe("toLlmError: 429 codes", () => {
  it.each(["concurrency_limit_exceeded", "fair_share_limit_exceeded", "rate_limit_exceeded"])(
    "%s is a retryable rate limit",
    (code) => {
      const e = toLlmError(apiError(429, code), NOW);
      expect(e).toBeInstanceOf(LlmRateLimitedError);
      expect(e.retryable).toBe(true);
    },
  );

  it("token_rate_limit_exceeded waits until resets_at", () => {
    const e = toLlmError(
      apiError(429, "token_rate_limit_exceeded", { resets_at: new Date(NOW + 20_000).toISOString() }),
      NOW,
    );
    expect(e).toBeInstanceOf(LlmRateLimitedError);
    expect(e.retryable).toBe(true);
    expect(e.retryAfterMs).toBe(20_000);
  });

  it("token_rate_limit_exceeded caps the wait at 60 s", () => {
    const e = toLlmError(
      apiError(429, "token_rate_limit_exceeded", { resets_at: new Date(NOW + 600_000).toISOString() }),
      NOW,
    );
    expect(e.retryAfterMs).toBe(60_000);
  });

  it("token_rate_limit_exceeded caps a long Retry-After at 60 s too", () => {
    const e = toLlmError(apiError(429, "token_rate_limit_exceeded", undefined, { "retry-after": "600" }), NOW);
    expect(e.retryAfterMs).toBe(60_000);
  });

  it("token_rate_limit_exceeded prefers Retry-After over resets_at", () => {
    const e = toLlmError(
      apiError(
        429,
        "token_rate_limit_exceeded",
        { resets_at: new Date(NOW + 20_000).toISOString() },
        { "retry-after": "5" },
      ),
      NOW,
    );
    expect(e.retryAfterMs).toBe(5_000);
  });

  it("daily_token_limit_exceeded is a non-retryable capacity error with the reset time", () => {
    const resetsAt = "2026-12-23T00:00:00Z";
    const e = toLlmError(apiError(429, "daily_token_limit_exceeded", { resets_at: resetsAt }), NOW);
    expect(e).toBeInstanceOf(LlmCapacityExhaustedError);
    expect(e).toBeInstanceOf(CapacityExhaustedError);
    expect(e.code).toBe("CAPACITY_EXHAUSTED");
    expect(e.stage).toBe("llm");
    expect(e.retryable).toBe(false);
    expect((e as LlmCapacityExhaustedError).providerCode).toBe("daily_token_limit_exceeded");
    expect((e as LlmCapacityExhaustedError).resetsAtMs).toBe(Date.parse(resetsAt));
    expect(classifyLlmError(apiError(429, "daily_token_limit_exceeded"), NOW).retry).toBe(false);
  });
});

describe("toLlmError: 402 and 503 codes", () => {
  it("insufficient_credits is a non-retryable service capacity error without the server message", () => {
    const e = toLlmError(apiError(402, "insufficient_credits"), NOW);
    expect(e).toBeInstanceOf(LlmCapacityExhaustedError);
    expect(e).toBeInstanceOf(CapacityExhaustedError);
    expect(e.code).toBe("SERVICE_CAPACITY_EXHAUSTED");
    expect(e.retryable).toBe(false);
    expect(e.message).not.toContain("msg for");
    expect(e.message).toContain("req-1");
  });

  it.each(["model_capacity_exhausted", "auto_pool_exhausted", "service_busy", "query_canceled"])(
    "%s is retryable unavailable",
    (code) => {
      const e = toLlmError(apiError(503, code), NOW);
      expect(e).toBeInstanceOf(LlmUnavailableError);
      expect(e.retryable).toBe(true);
    },
  );

  it("execution_unknown is never retried", () => {
    const e = toLlmError(apiError(503, "execution_unknown"), NOW);
    expect(e).toBeInstanceOf(LlmExecutionUnknownError);
    expect(e.retryable).toBe(false);
    expect(classifyLlmError(apiError(503, "execution_unknown"), NOW).retry).toBe(false);
  });

  it("an unknown 4xx code stays a request error", () => {
    expect(toLlmError(apiError(400, "invalid_request"), NOW)).toBeInstanceOf(LlmRequestError);
  });

  it.each([
    [402, "insufficient_credits", "SERVICE_CAPACITY_EXHAUSTED"],
    [429, "daily_token_limit_exceeded", "CAPACITY_EXHAUSTED"],
  ])("maps %i %s on the speech endpoint to a TTS-stage capacity error", (status, code, appCode) => {
    const e = toTtsError(apiError(status, code), NOW);
    expect(e).toBeInstanceOf(LlmCapacityExhaustedError);
    expect(e).not.toBeInstanceOf(TtsRequestError);
    expect(e.code).toBe(appCode);
    expect(e.stage).toBe("tts");
    expect(e.retryable).toBe(false);
    expect((e as LlmCapacityExhaustedError).providerCode).toBe(code);
  });
});

describe("reportAccountExhausted", () => {
  it("logs insufficient_credits at error level without the key or the server message", () => {
    const log = memoryLogger();
    reportAccountExhausted(toLlmError(apiError(402, "insufficient_credits"), NOW), log.logger, {
      endpoint: "chat",
      model: "m",
    });
    expect(log.lines).toEqual([
      {
        level: "error",
        msg: "evren.insufficient_credits",
        f: { endpoint: "chat", model: "m", code: "insufficient_credits", requestId: "req-1" },
      },
    ]);
  });

  it("logs daily_token_limit_exceeded at warn level with the reset time", () => {
    const log = memoryLogger();
    const err = apiError(429, "daily_token_limit_exceeded", { resets_at: "2026-12-23T00:00:00Z" });
    reportAccountExhausted(toLlmError(err, NOW), log.logger, { endpoint: "chat" });
    expect(log.lines[0]?.level).toBe("warn");
    expect(log.lines[0]?.msg).toBe("evren.daily_token_limit");
    expect(log.lines[0]?.f?.resetsAt).toBe("2026-12-23T00:00:00.000Z");
  });

  it("ignores other errors", () => {
    const log = memoryLogger();
    reportAccountExhausted(toLlmError(apiError(503, "service_busy"), NOW), log.logger, { endpoint: "chat" });
    expect(log.lines).toEqual([]);
  });
});
