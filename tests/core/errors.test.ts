import { describe, expect, it } from "vitest";
import * as E from "../../src/core/errors";

describe("errors", () => {
  it("flags retryability", () => {
    expect(new E.LlmRateLimitedError().retryable).toBe(true);
    expect(new E.LlmUnavailableError().retryable).toBe(true);
    expect(new E.TtsRateLimitedError().retryable).toBe(true);
    expect(new E.TtsUnavailableError().retryable).toBe(true);
    expect(new E.LlmExecutionUnknownError().retryable).toBe(false);
    expect(new E.ConfigError("x").retryable).toBe(false);
    expect(new E.LlmRequestError().retryable).toBe(false);
  });
  it("tells the user to accept EVREN terms themselves", () => {
    expect(new E.LlmTermsNotAcceptedError().message).toMatch(/accept the EVREN terms yourself/i);
  });
  it("carries details, cause and name", () => {
    const cause = new Error("root");
    const e = new E.LlmRateLimitedError("slow", { retryAfterMs: 1500, cause });
    expect(e.retryAfterMs).toBe(1500);
    expect(e.cause).toBe(cause);
    expect(e.name).toBe("LlmRateLimitedError");
    expect(e.code).toBe("LLM_RATE_LIMITED");
    expect(e.stage).toBe("llm");
  });
  it("carries problems and failures", () => {
    expect(new E.SchemaValidationError("bad", ["a", "b"]).problems).toEqual(["a", "b"]);
    expect(new E.ReadinessError("no", ["f"]).failures).toEqual(["f"]);
  });
  it("isAppError discriminates", () => {
    expect(E.isAppError(new E.ConfigError("x"))).toBe(true);
    expect(E.isAppError(new Error("x"))).toBe(false);
    expect(E.isAppError("x")).toBe(false);
  });
});
