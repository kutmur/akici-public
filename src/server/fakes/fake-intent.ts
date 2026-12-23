import { NARRATION_MODES, isNarrationMode, type NarrationMode } from "../../core/narration-mode";
import type { IntentDecider, IntentDecision } from "../adapters/evren/decision";

export class FakeIntentDecider implements IntentDecider {
  readonly model = "fake-intent";

  async decide(prompt: string): Promise<IntentDecision> {
    if (prompt.includes("[[intentfail]]")) throw new Error("fake intent failure");
    const tagged = /\[\[mode:([a-z_]+)\]\]/.exec(prompt)?.[1];
    const mode: NarrationMode = isNarrationMode(tagged) ? tagged : "educational";
    const probabilities: Partial<Record<NarrationMode, number>> = {};
    for (const m of NARRATION_MODES) probabilities[m] = m === mode ? 0.9 : 0.01;
    return { mode, prob: 0.9, probabilities, costCr: 0 };
  }
}
