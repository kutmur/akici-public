import type { StageName } from "./ports";

export interface AppErrorDetails {
  code?: string;
  stage?: StageName;
  retryAfterMs?: number;
  cause?: unknown;
}

export abstract class AppError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly stage?: StageName;
  readonly retryAfterMs?: number;

  constructor(message: string, code: string, retryable: boolean, details: AppErrorDetails = {}) {
    super(message, details.cause === undefined ? undefined : { cause: details.cause });
    this.name = new.target.name;
    this.code = details.code ?? code;
    this.retryable = retryable;
    this.stage = details.stage;
    this.retryAfterMs = details.retryAfterMs;
  }
}

export function isAppError(e: unknown): e is AppError {
  return e instanceof AppError;
}

export class ConfigError extends AppError {
  constructor(message: string, details?: AppErrorDetails) {
    super(message, "CONFIG_INVALID", false, details);
  }
}
export class LlmTermsNotAcceptedError extends AppError {
  constructor(message?: string, details?: AppErrorDetails) {
    super(
      message ?? "EVREN terms have not been accepted for this account. Accept the EVREN terms yourself, then retry.",
      "LLM_TERMS_NOT_ACCEPTED",
      false,
      { stage: "llm", ...details },
    );
  }
}
export class LlmBudgetExhaustedError extends AppError {
  constructor(message = "The LLM daily token budget is exhausted.", details?: AppErrorDetails) {
    super(message, "LLM_BUDGET_EXHAUSTED", false, { stage: "llm", ...details });
  }
}
export class LlmRateLimitedError extends AppError {
  constructor(message = "The LLM rate limit was hit.", details?: AppErrorDetails) {
    super(message, "LLM_RATE_LIMITED", true, { stage: "llm", ...details });
  }
}
export class LlmUnavailableError extends AppError {
  constructor(message = "The LLM service is unavailable.", details?: AppErrorDetails) {
    super(message, "LLM_UNAVAILABLE", true, { stage: "llm", ...details });
  }
}

export class LlmEmptyResponseError extends LlmUnavailableError {
  constructor(message = "The LLM response was empty.", details?: AppErrorDetails) {
    super(message, details);
  }
}

export class LlmExecutionUnknownError extends AppError {
  constructor(message = "The LLM request outcome is unknown.", details?: AppErrorDetails) {
    super(message, "LLM_EXECUTION_UNKNOWN", false, { stage: "llm", ...details });
  }
}
export class LlmRequestError extends AppError {
  constructor(message = "The LLM rejected the request.", details?: AppErrorDetails) {
    super(message, "LLM_REQUEST_INVALID", false, { stage: "llm", ...details });
  }
}
export class SchemaValidationError extends AppError {
  readonly problems: string[];
  constructor(message: string, problems: string[] = [], details?: AppErrorDetails) {
    super(message, "SCHEMA_INVALID", false, { stage: "validating", ...details });
    this.problems = problems;
  }
}
export class TtsRateLimitedError extends AppError {
  constructor(message = "The TTS rate limit was hit.", details?: AppErrorDetails) {
    super(message, "TTS_RATE_LIMITED", true, { stage: "tts", ...details });
  }
}
export class TtsRequestError extends AppError {
  constructor(message = "The TTS service rejected the request.", details?: AppErrorDetails) {
    super(message, "TTS_REQUEST_INVALID", false, { stage: "tts", ...details });
  }
}
export class TtsUnavailableError extends AppError {
  constructor(message = "The TTS service is unavailable.", details?: AppErrorDetails) {
    super(message, "TTS_UNAVAILABLE", true, { stage: "tts", ...details });
  }
}
export class TimingAlignmentError extends AppError {
  constructor(message = "Narration timing does not align with the audio.", details?: AppErrorDetails) {
    super(message, "TIMING_MISALIGNED", false, { stage: "assembling", ...details });
  }
}
export class ReadinessError extends AppError {
  readonly failures: string[];
  constructor(message: string, failures: string[] = [], details?: AppErrorDetails) {
    super(message, "NOT_READY", false, { stage: "verifying", ...details });
    this.failures = failures;
  }
}

export class LlmSafetyBlockedError extends AppError {
  constructor(message = "The prompt was rejected by the model's safety filter.", details?: AppErrorDetails) {
    super(message, "PROMPT_REJECTED", false, { stage: "llm", ...details });
  }
}

export class LlmAuthError extends AppError {
  constructor(message = "The LLM provider rejected the system credentials.", details?: AppErrorDetails) {
    super(message, "LLM_AUTH", false, { stage: "llm", ...details });
  }
}
export class LlmSlowError extends AppError {
  readonly reason: "first_token_timeout" | "content_start_timeout" | "slow";
  constructor(
    reason: "first_token_timeout" | "content_start_timeout" | "slow",
    message = "The LLM provider was too slow.",
    details?: AppErrorDetails,
  ) {
    super(message, "LLM_SLOW", false, { stage: "llm", ...details });
    this.reason = reason;
  }
}
export class CapacityExhaustedError extends AppError {
  constructor(message = "Daily capacity is exhausted.", details?: AppErrorDetails) {
    super(message, "CAPACITY_EXHAUSTED", false, details);
  }
}
export const SERVICE_CAPACITY_CODE = "SERVICE_CAPACITY_EXHAUSTED";
export class LlmCapacityExhaustedError extends CapacityExhaustedError {
  readonly providerCode: string;
  readonly resetsAtMs?: number;
  constructor(providerCode: string, message?: string, details: AppErrorDetails & { resetsAtMs?: number } = {}) {
    const { resetsAtMs, ...rest } = details;
    super(message ?? `The EVREN account capacity is exhausted (${providerCode}).`, {
      stage: "llm",
      ...(providerCode === "insufficient_credits" ? { code: SERVICE_CAPACITY_CODE } : {}),
      ...rest,
    });
    this.providerCode = providerCode;
    this.resetsAtMs = resetsAtMs;
  }
}
export class ProviderUnavailableError extends AppError {
  constructor(message = "No provider is available for this request.", details?: AppErrorDetails) {
    super(message, "PROVIDER_UNAVAILABLE", false, details);
  }
}

export class UnauthenticatedError extends AppError {
  constructor(message = "Sign in to continue.", details?: AppErrorDetails) {
    super(message, "UNAUTHENTICATED", false, details);
  }
}
export class BannedError extends AppError {
  constructor(message = "This account is suspended.", details?: AppErrorDetails) {
    super(message, "BANNED", false, details);
  }
}
export class TermsRequiredError extends AppError {
  constructor(message = "The current terms must be accepted.", details?: AppErrorDetails) {
    super(message, "TERMS_REQUIRED", false, details);
  }
}
export class EmailUnverifiedError extends AppError {
  constructor(message = "Verify your email address to continue.", details?: AppErrorDetails) {
    super(message, "EMAIL_UNVERIFIED", false, details);
  }
}
export class EmailDisposableError extends AppError {
  constructor(message = "Disposable email addresses cannot be used.", details?: AppErrorDetails) {
    super(message, "EMAIL_DISPOSABLE", false, details);
  }
}
export class TurnstileFailedError extends AppError {
  constructor(message = "The human check failed.", details?: AppErrorDetails) {
    super(message, "TURNSTILE_FAILED", false, details);
  }
}

export class AuthUnavailableError extends AppError {
  constructor(message = "Authentication is temporarily unavailable.", details?: AppErrorDetails) {
    super(message, "AUTH_UNAVAILABLE", true, details);
  }
}
export class RateLimitedError extends AppError {
  readonly retryAfterSec: number;
  constructor(retryAfterSec: number, message = "Too many requests.", details?: AppErrorDetails) {
    super(message, "RATE_LIMITED", true, { retryAfterMs: retryAfterSec * 1000, ...details });
    this.retryAfterSec = retryAfterSec;
  }
}

export class PromptRejectedError extends AppError {
  constructor(message = "The prompt was rejected.", details?: AppErrorDetails) {
    super(message, "PROMPT_REJECTED", false, details);
  }
}
