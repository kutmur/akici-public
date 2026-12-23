import type {
  CostRecorder,
  JobCost,
  LlmAttempt,
  LlmProviderId,
  LlmUsage,
  PricingTable,
  TtsProviderId,
} from "../../core/ports";

export interface JobCostRecorder extends CostRecorder {
  finalize(pricing: PricingTable, at: Date): JobCost;
}

interface LlmEntry {
  provider: LlmProviderId;
  model: string;
  usage: LlmUsage;

  costCr?: number;
}
interface TtsEntry {
  provider: TtsProviderId;
  seconds: number;
  quotaWeight?: number;
}

const TTS_PRICING_MODEL: Record<TtsProviderId, string> = {
  evren: "voxcpm2",
  azure: "azure",
  fake: "fake",
};

export function createCostRecorder(): JobCostRecorder {
  const cost: JobCost = {
    usedFallback: false,
    inputTok: 0,
    outputTok: 0,
    cachedTok: 0,
    thoughtTok: 0,
    costUsd: 0,
    costCr: 0,
    ttsSeconds: 0,
    attempts: [],
  };
  const llm: LlmEntry[] = [];
  const tts: TtsEntry[] = [];

  const copy = (): JobCost => ({ ...cost, attempts: cost.attempts.map((a: LlmAttempt) => ({ ...a })) });

  return {
    recordLlm(r) {
      cost.llmProvider = r.provider;
      cost.llmModel = r.model;
      if (!r.usage) return;
      cost.inputTok += r.usage.inputTokens;
      cost.outputTok += r.usage.outputTokens;
      cost.cachedTok += r.usage.cachedInputTokens ?? 0;
      cost.thoughtTok += r.usage.thoughtTokens ?? 0;
      llm.push({
        provider: r.provider,
        model: r.model,
        usage: { ...r.usage },
        ...(r.costCr !== undefined ? { costCr: r.costCr } : {}),
      });
    },
    recordAttempt(a) {
      cost.attempts.push({ ...a });
    },
    recordTts(r) {
      cost.ttsProvider = r.provider;
      cost.ttsSeconds += r.seconds;
      tts.push({ provider: r.provider, seconds: r.seconds, quotaWeight: r.quotaWeight });
    },
    markFallback() {
      cost.usedFallback = true;
    },
    snapshot: copy,
    finalize(pricing, at) {
      let llmUsd = 0;
      let ttsUsd = 0;
      let cr = 0;
      for (const e of llm) {
        const c = pricing.llmCost(e.provider, e.model, e.usage, at);
        llmUsd += c.usd;
        cr += e.costCr ?? c.cr;
      }
      for (const e of tts) {
        const c = pricing.ttsCost(e.provider, TTS_PRICING_MODEL[e.provider], e.seconds, at, e.quotaWeight);
        ttsUsd += c.usd;
        cr += c.cr;
      }
      return { ...copy(), costUsd: llmUsd + ttsUsd, costCr: cr, llmCostUsd: llmUsd, ttsCostUsd: ttsUsd };
    },
  };
}
