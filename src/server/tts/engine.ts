import type { CharEvent } from "../../timeline/align";

export interface SynthesisJob {
  text: string;

  lang: string;

  outFile: string;

  voice?: string;
}

export interface SynthesisResult {
  events: CharEvent[];
  duration: number;

  voice: string;

  quotaWeight?: number;
}

export interface TtsEngine {
  readonly name: string;

  readonly extension: string;

  voiceFor(lang: string, override?: string): Promise<string>;
  synthesize(jobs: SynthesisJob[], signal?: AbortSignal): Promise<SynthesisResult[]>;
}
