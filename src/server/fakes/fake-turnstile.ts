import type { TurnstileOutcome, TurnstileVerifier } from "../../core/ports/abuse";

export class FakeTurnstileVerifier implements TurnstileVerifier {
  async verify(token: string | undefined): Promise<TurnstileOutcome> {
    if (token === undefined || token.trim() === "") return "invalid";
    if (token === "fake-invalid") return "invalid";
    if (token === "fake-unavailable") return "unavailable";
    return "ok";
  }
}
