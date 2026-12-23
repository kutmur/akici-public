import type { CreateJobRequest } from "../../../shared/contracts";
import type { VoiceId } from "../../../shared/voices";

export function buildCreateJobBody(prompt: string, voice: VoiceId, model?: string): CreateJobRequest {
  return { prompt, language: "auto", voice, ...(model ? { model } : {}) };
}
