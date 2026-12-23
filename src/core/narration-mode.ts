export const NARRATION_MODES = [
  "educational",
  "concise",
  "deep_dive",
  "practical",
  "socratic",
  "critical",
  "storytelling",
  "decisive",
  "casual",
  "executive",
  "debate",
] as const;

export type NarrationMode = (typeof NARRATION_MODES)[number];

export const DEFAULT_NARRATION_MODE: NarrationMode = "educational";

export function isNarrationMode(v: unknown): v is NarrationMode {
  return typeof v === "string" && (NARRATION_MODES as readonly string[]).includes(v);
}

export interface IntentInfo {
  mode: NarrationMode;
  prob: number;
  model: string;
  ms: number;
  costCr: number;
  fallback?: "off" | "error" | "timeout" | "low_confidence";
}
