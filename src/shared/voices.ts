export const VOICES = ["deniz", "ece", "emre", "kaan"] as const;

export type VoiceId = (typeof VOICES)[number];

export const DEFAULT_VOICE: VoiceId = "ece";

export function isVoiceId(v: unknown): v is VoiceId {
  return typeof v === "string" && (VOICES as readonly string[]).includes(v);
}

export function voicePreviewUrl(id: VoiceId): string {
  return `/voice-previews/${id}.mp3`;
}
