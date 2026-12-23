import { resolveAzureVoice } from "../adapters/azure/speech";
import { SentenceTtsEngine, type EvrenTtsEngineOptions } from "./evren-engine";
import type { TtsClient } from "../../core/ports";

export interface AzureTtsEngineOptions extends Omit<EvrenTtsEngineOptions, "voice"> {
  voice?: string;
  voiceMap: Record<string, string>;
}

export function createAzureTtsEngine(client: TtsClient, opts: AzureTtsEngineOptions): SentenceTtsEngine {
  const { voiceMap, voice, ...rest } = opts;
  return new SentenceTtsEngine(client, {
    ...rest,
    name: "azure",
    label: "Azure",
    voice: resolveAzureVoice(voiceMap, voice ?? "ece"),
    resolveVoice: (v) => resolveAzureVoice(voiceMap, v),
  });
}
