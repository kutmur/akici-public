import type { TurnstileAction } from "../../shared/turnstile";

export type ModerationResult = {
  status: "passed" | "flagged" | "unavailable";
  categories?: string[];

  controversial?: boolean;

  reason?: "busy";
};

export interface Moderator {
  check(text: string, signal?: AbortSignal): Promise<ModerationResult>;
}

export type TurnstileOutcome = "ok" | "invalid" | "unavailable";

export interface TurnstileVerifier {
  verify(token: string | undefined, ip: string | null, action: TurnstileAction): Promise<TurnstileOutcome>;
}

export type RateLimitDecision = { allowed: boolean; retryAfterSec: number };

export interface RateLimiter {
  hit(key: string): RateLimitDecision;
}
