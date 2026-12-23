import type { Say } from "../../markup/types";
import { spokenText } from "../../timeline/tts-text";
import type { VoiceEntry } from "../../timeline/voice";
import { voiceKey } from "../../timeline/voice-key";

export function keyForSay(say: Say): string {
  return voiceKey(say.lang, spokenText(say.text));
}

export function entryForSay(entries: Record<string, VoiceEntry>, say: Say): VoiceEntry | undefined {
  return entries[keyForSay(say)];
}
