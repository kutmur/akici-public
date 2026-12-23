import { writeFileSync } from "node:fs";
import { silentWav } from "../tts/wav";
import type { SynthesisJob, SynthesisResult, TtsEngine } from "../tts/engine";
import { TtsUnavailableError } from "../../core/errors";
import { simulateSay } from "../../timeline/voice";
import type { Sleeper } from "./sleep";

export interface FakeTtsOptions {
  sleeper: Sleeper;

  delayMs?: number;
  failTts?: boolean;
}

export class FakeTtsEngine implements TtsEngine {
  readonly name = "fake-tts";
  readonly extension = "wav";

  constructor(private readonly opts: FakeTtsOptions) {}

  async voiceFor(_lang?: string, override?: string): Promise<string> {
    return override ? `fake-${override}` : "fake-voice";
  }

  async synthesize(jobs: SynthesisJob[]): Promise<SynthesisResult[]> {
    const results: SynthesisResult[] = [];
    for (const job of jobs) {
      await this.opts.sleeper.sleep(this.opts.delayMs ?? 80);
      if (this.opts.failTts) throw new TtsUnavailableError("The fake TTS service is unavailable.");
      const sim = simulateSay(job.text);
      writeFileSync(job.outFile, silentWav(sim.duration));
      let pos = 0;
      const events = job.text.split(" ").map((w, i) => {
        const e = { charStart: pos, charEnd: pos + w.length, start: sim.words[i]!.start, end: sim.words[i]!.end };
        pos += w.length + 1;
        return e;
      });
      results.push({ voice: job.voice ? `fake-${job.voice}` : "fake-voice", duration: sim.duration, events });
    }
    return results;
  }
}
