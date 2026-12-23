import type { VoiceEntry } from "../../timeline/voice";

export interface SynthesizedArtifact {
  xml: string;
  explainerPath: string;
  entries: Record<string, VoiceEntry>;
}

export interface AssembledArtifact extends SynthesizedArtifact {
  name: string;
  duration: number;
}

export interface PipelineResult {
  explainerPath: string;
  name: string;
}

export interface SceneChecker {
  check(jobId: string, signal?: AbortSignal): Promise<string[]>;
}

export const noopSceneChecker: SceneChecker = { check: async () => [] };
