import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { SynthesisJob, SynthesisResult, TtsEngine } from "./engine";
import { decodeWav, encodeWav, findPauses, trimSilence } from "./wav";
import { TtsRequestError } from "../../core/errors";
import type { Logger, TtsClient } from "../../core/ports";
import type { CharEvent } from "../../timeline/align";
import { MAX_SENTENCE_CHARS, splitSentences, type Sentence } from "../../timeline/sentences";
import { estimateSentenceEvents } from "../../timeline/word-timing";

export const TTS_MAX_CHARS = 800;

export interface SentenceTtsEngineOptions {
  name: string;

  label?: string;

  voice: string;

  resolveVoice?: (voice: string) => string;

  concurrency?: number;

  sentenceGapS?: number;

  maxChars?: number;
  logger?: Logger;
}

export type EvrenTtsEngineOptions = Omit<SentenceTtsEngineOptions, "name" | "label">;

interface Clip {
  samples: Int16Array;
  pauses: Array<{ start: number; end: number }>;
  sampleRate: number;
  quotaWeight?: number;
}

function joinClips(
  clips: Int16Array[],
  sampleRate: number,
  gapsS: number[],
): { samples: Int16Array; offsets: Array<{ start: number; end: number }> } {
  const gaps = clips.map((_, i) => (i < clips.length - 1 ? Math.round((gapsS[i] ?? 0) * sampleRate) : 0));
  const samples = new Int16Array(clips.reduce((n, c, i) => n + c.length + gaps[i], 0));
  const offsets: Array<{ start: number; end: number }> = [];
  let pos = 0;
  clips.forEach((c, i) => {
    samples.set(c, pos);
    offsets.push({ start: pos / sampleRate, end: (pos + c.length) / sampleRate });
    pos += c.length + gaps[i];
  });
  return { samples, offsets };
}

export class SentenceTtsEngine implements TtsEngine {
  readonly name: string;
  readonly extension = "wav";
  private readonly label: string;
  private readonly voice: string;
  private readonly resolveVoice: (voice: string) => string;
  private readonly concurrency: number;
  private readonly gapS: number;
  private readonly maxChars: number;

  constructor(
    private readonly client: TtsClient,
    opts: SentenceTtsEngineOptions,
  ) {
    this.name = opts.name;
    this.label = opts.label ?? opts.name;
    this.voice = opts.voice;
    this.resolveVoice = opts.resolveVoice ?? ((v) => v);
    this.concurrency = Math.max(1, opts.concurrency ?? 2);
    this.gapS = opts.sentenceGapS ?? 0.25;
    this.maxChars = Math.min(MAX_SENTENCE_CHARS, Math.max(1, Math.floor(opts.maxChars ?? TTS_MAX_CHARS)));
    this.logger = opts.logger;
  }
  private readonly logger?: Logger;

  async voiceFor(_lang?: string, override?: string): Promise<string> {
    return this.pick(override);
  }

  private pick(override?: string): string {
    return override ? this.resolveVoice(override) : this.voice;
  }

  async synthesize(jobs: SynthesisJob[], signal?: AbortSignal): Promise<SynthesisResult[]> {
    const plans = jobs.map((job) => {
      const words = job.text.split(" ");
      const sentences = splitSentences(words, this.maxChars);
      if (sentences.length === 0 || job.text.trim() === "") throw new TtsRequestError("A narration line has no words.");

      if (sentences.some((s) => s.text.length > this.maxChars)) {
        throw new TtsRequestError(`A narration line has a word longer than ${this.maxChars} characters.`);
      }
      return { job, words, sentences, clips: new Array<Clip>(sentences.length) };
    });
    const tasks = plans.flatMap((plan) => plan.sentences.map((s, i) => ({ plan, sentence: s, index: i })));

    const inner = new AbortController();
    const onAbort = () => inner.abort(signal?.reason);
    if (signal?.aborted) onAbort();
    signal?.addEventListener("abort", onAbort, { once: true });
    let next = 0;
    let failure: { error: unknown } | undefined;
    const worker = async () => {
      while (!failure && !inner.signal.aborted) {
        const t = tasks[next++];
        if (!t) return;
        try {
          t.plan.clips[t.index] = await this.speak(t.sentence, this.pick(t.plan.job.voice), inner.signal);
        } catch (error) {
          failure ??= { error };
          inner.abort(error);
        }
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.min(this.concurrency, tasks.length) }, worker));
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
    if (failure) throw failure.error;
    signal?.throwIfAborted();

    return plans.map(({ job, words, sentences, clips }) => this.assemble(job, words, sentences, clips));
  }

  private async speak(sentence: Sentence, voice: string, signal: AbortSignal): Promise<Clip> {
    const res = await this.client.synthesize({ text: sentence.text, voice }, signal);
    let decoded;
    try {
      decoded = decodeWav(res.audio);
    } catch (e) {
      throw new TtsRequestError(`The TTS audio could not be decoded: ${e instanceof Error ? e.message : String(e)}`, {
        cause: e,
      });
    }
    const trimmed = trimSilence(decoded.samples, decoded.sampleRate);
    if (trimmed.samples.length === 0) throw new TtsRequestError("The TTS returned empty audio for a sentence.");
    if (!trimmed.voiced)
      throw new TtsRequestError(`${this.label} returned silent audio for a sentence`, { code: "TTS_SILENT_AUDIO" });
    return {
      samples: trimmed.samples,
      pauses: findPauses(trimmed.samples, decoded.sampleRate),
      sampleRate: decoded.sampleRate,
      quotaWeight: res.quotaWeight,
    };
  }

  private assemble(job: SynthesisJob, words: string[], sentences: Sentence[], clips: Clip[]): SynthesisResult {
    const rate = clips[0].sampleRate;
    if (clips.some((c) => c.sampleRate !== rate)) throw new TtsRequestError("The TTS returned mixed sample rates.");

    const { samples, offsets } = joinClips(
      clips.map((c) => c.samples),
      rate,
      sentences.map((s) => (s.cut ? 0 : this.gapS)),
    );
    const events: CharEvent[] = [];
    sentences.forEach((s, i) => {
      const window = offsets[i];
      const pauses = clips[i].pauses.map((p) => ({ start: window.start + p.start, end: window.start + p.end }));
      events.push(...estimateSentenceEvents(words, s, window, pauses));
    });
    mkdirSync(dirname(job.outFile), { recursive: true });
    writeFileSync(job.outFile, encodeWav(samples, rate));
    this.logger?.info(`${this.name}.tts.line`, {
      sentences: sentences.length,
      words: words.length,
      seconds: samples.length / rate,
    });
    const result: SynthesisResult = { events, duration: samples.length / rate, voice: this.pick(job.voice) };
    for (const c of clips) {
      if (c.quotaWeight !== undefined) result.quotaWeight = Math.max(result.quotaWeight ?? 0, c.quotaWeight);
    }
    return result;
  }
}

export class EvrenTtsEngine extends SentenceTtsEngine {
  constructor(client: TtsClient, opts: EvrenTtsEngineOptions) {
    super(client, { ...opts, name: "evren", label: "EVREN" });
  }
}
