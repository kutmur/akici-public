import { DEFAULT_VOICE, isVoiceId, type VoiceId } from "../../shared/voices";

export const VOICE_KEY = "akici.voice";

type VoiceStorage = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): VoiceStorage | undefined {
  try {
    return localStorage;
  } catch {
    return undefined;
  }
}

export function loadVoice(storage: VoiceStorage | undefined = defaultStorage()): VoiceId {
  try {
    const v = storage?.getItem(VOICE_KEY);
    return isVoiceId(v) ? v : DEFAULT_VOICE;
  } catch {
    return DEFAULT_VOICE;
  }
}

export function saveVoice(id: VoiceId, storage: VoiceStorage | undefined = defaultStorage()): void {
  try {
    storage?.setItem(VOICE_KEY, id);
  } catch {}
}
