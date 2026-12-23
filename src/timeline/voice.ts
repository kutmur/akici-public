import type { Say } from "../markup/types";
import { parseNarration } from "./narration";
import { spokenText } from "./tts-text";
import { voiceKey } from "./voice-key";

export interface WordTiming {
  start: number;
  end: number;
}

export interface SayAudio {
  words: WordTiming[];
  duration: number;
  audioUrl?: string;
}

export interface VoiceProvider {
  voice(say: Say): Promise<SayAudio>;
}

export function simulateSay(text: string): SayAudio {
  const { words } = parseNarration(text);
  const timings: WordTiming[] = [];
  let t = 0;
  for (const word of words) {
    const letters = word.replace(/[^\p{L}\p{N}]/gu, "").length;
    const dur = Math.min(0.75, 0.14 + 0.05 * letters);
    timings.push({ start: t, end: t + dur });
    t += dur;
    if (/[.!?]["')\]]?$/.test(word)) t += 0.32;
    else if (/[,;:]$/.test(word)) t += 0.16;
  }
  return { words: timings, duration: Number(t.toFixed(3)) };
}

export class SimulatedVoice implements VoiceProvider {
  async voice(say: Say): Promise<SayAudio> {
    return simulateSay(say.text);
  }
}

const PLACEHOLDER_ORIGIN = "http://voice.invalid";

export function resolveAudioUrl(baseUrl: string, audio: string): string {
  const base = new URL(baseUrl, PLACEHOLDER_ORIGIN);
  const url = new URL(audio, base);
  if (url.origin === PLACEHOLDER_ORIGIN) return url.pathname + url.search;
  return url.href;
}

export interface VoiceEntry {
  audio: string;
  words: WordTiming[];
  duration: number;
  engine: string;
  voice: string;
  lang: string;
  text: string;
}

export interface VoiceManifest {
  version: 1;
  entries: Record<string, VoiceEntry>;
}

export function spokenWords(say: Say): string[] {
  return parseNarration(say.text).words;
}

export class CachedVoice implements VoiceProvider {
  readonly stats = { voiced: 0, missing: 0 };
  readonly voices = new Set<string>();

  constructor(
    private readonly manifest: VoiceManifest | null,
    private readonly baseUrl = "/voice/",
    private readonly fallback: VoiceProvider = new SimulatedVoice(),
  ) {}

  static async load(url = "/voice/manifest.json", fetchFn: typeof fetch = fetch): Promise<CachedVoice> {
    const base = (url.split(/[?#]/, 1)[0] ?? url).replace(/[^/]*$/, "");
    try {
      const res = await fetchFn(url, { cache: "no-cache" });
      if (!res.ok) return new CachedVoice(null, base);
      const data = (await res.json()) as VoiceManifest;
      return new CachedVoice(data?.version === 1 ? data : null, base);
    } catch {
      return new CachedVoice(null, base);
    }
  }

  get available(): boolean {
    return this.manifest !== null;
  }

  async voice(say: Say): Promise<SayAudio> {
    const words = spokenWords(say);
    const entry = this.manifest?.entries[voiceKey(say.lang, spokenText(say.text))];
    if (entry && entry.words.length === words.length) {
      this.stats.voiced++;
      this.voices.add(entry.voice);
      return { words: entry.words, duration: entry.duration, audioUrl: resolveAudioUrl(this.baseUrl, entry.audio) };
    }
    this.stats.missing++;
    return this.fallback.voice(say);
  }
}

export function voiceStatus(voice: CachedVoice): string {
  const { voiced, missing } = voice.stats;
  const names = [...voice.voices].join(", ");
  if (!voiced) return "Simulated timing, no audio. Run npm run voice to synthesize the narration.";
  if (missing)
    return `Voice: ${names}. ${missing} edited or new line${missing > 1 ? "s use" : " uses"} simulated timing until you run npm run voice.`;
  return `Voice: ${names} · word timing estimated`;
}
