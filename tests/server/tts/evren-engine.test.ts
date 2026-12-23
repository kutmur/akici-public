import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { decodeWav, encodeWav } from "../../../src/server/tts/wav";
import { TtsRequestError, TtsUnavailableError } from "../../../src/core/errors";
import type { TtsClient, TtsRequest } from "../../../src/core/ports";
import { MAX_TTS_CHARS } from "../../../src/server/adapters/evren/speech";
import { EvrenTtsEngine, TTS_MAX_CHARS } from "../../../src/server/tts/evren-engine";
import { alignWords } from "../../../src/timeline/align";
import { splitSentences } from "../../../src/timeline/sentences";
import { join as cat, silence, tone } from "../../support/audio";
import { tempDir } from "../../support/tmp";

const R = 24000;
const temps: Array<ReturnType<typeof tempDir>> = [];
afterEach(() => temps.splice(0).forEach((t) => t.cleanup()));
const out = () => {
  const t = tempDir("evren-engine");
  temps.push(t);
  return t.dir;
};

function fakeClient(log: TtsRequest[] = []): TtsClient {
  return {
    name: "fake",
    async synthesize(req) {
      log.push(req);
      const parts = req.text.split(",").map((p) => tone(0.05 * p.length, R));
      const body = parts.flatMap((p, i) => (i ? [silence(0.3, R), p] : [p]));
      return { audio: encodeWav(cat(silence(0.3, R), ...body, silence(0.2, R)), R), sampleRate: R };
    },
  };
}

describe("EvrenTtsEngine", () => {
  it("rejects a silent sentence clip with TTS_SILENT_AUDIO", async () => {
    const silent: TtsClient = {
      name: "silent",
      async synthesize() {
        return { audio: encodeWav(silence(0.5, R), R), sampleRate: R };
      },
    };
    const engine = new EvrenTtsEngine(silent, { voice: "deniz", sentenceGapS: 0.25 });
    const job = { text: "Merhaba dünya.", lang: "tr-TR", outFile: join(out(), "s.wav") };
    await expect(engine.synthesize([job])).rejects.toMatchObject({
      code: "TTS_SILENT_AUDIO",
      message: "EVREN returned silent audio for a sentence",
    });
  });

  it("writes a WAV per line with one monotonic event per word and a matching duration", async () => {
    const dir = out();
    const log: TtsRequest[] = [];
    const engine = new EvrenTtsEngine(fakeClient(log), { voice: "deniz", sentenceGapS: 0.25 });
    const text = "Merhaba dünya, bugün hava çok güzel. Yarın yağmur yağacak galiba.";
    const outFile = join(dir, "a.wav");
    const [r] = await engine.synthesize([{ text, lang: "tr-TR", outFile }]);
    expect(engine.extension).toBe("wav");
    expect(await engine.voiceFor()).toBe("deniz");
    expect(r.voice).toBe("deniz");
    expect(log.map((q) => q.voice)).toEqual(["deniz", "deniz"]);
    expect(log.map((q) => q.text)).toEqual(["Merhaba dünya, bugün hava çok güzel.", "Yarın yağmur yağacak galiba."]);

    const words = text.split(" ");
    expect(r.events).toHaveLength(words.length);
    r.events.forEach((e, i) => expect(text.slice(e.charStart, e.charEnd)).toBe(words[i]));
    r.events.forEach((e, i) => {
      expect(e.end!).toBeGreaterThanOrEqual(e.start);
      if (i) expect(e.start).toBeGreaterThanOrEqual(r.events[i - 1].start);
    });

    const wav = decodeWav(new Uint8Array(readFileSync(outFile)));
    expect(wav.samples.length / wav.sampleRate).toBeCloseTo(r.duration, 3);

    expect(r.duration).toBeGreaterThan(2);
    expect(alignWords(words, r.events, r.duration)).toHaveLength(words.length);

    expect(r.events[2].start - r.events[1].end!).toBeGreaterThan(0.2);

    expect(r.events[6].start).toBeGreaterThan(r.events[5].end! + 0.2);
  });

  it("respects the concurrency limit across lines", async () => {
    let active = 0;
    let peak = 0;
    const inner = fakeClient();
    const client: TtsClient = {
      name: "slow",
      async synthesize(req, signal) {
        active++;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 10));
        active--;
        return inner.synthesize(req, signal);
      },
    };
    const dir = out();
    const engine = new EvrenTtsEngine(client, { voice: "ece", concurrency: 2 });
    const text = "Bir iki üç dört. Beş altı yedi sekiz. Dokuz on onbir oniki.";
    const res = await engine.synthesize([
      { text, lang: "tr-TR", outFile: join(dir, "1.wav") },
      { text, lang: "tr-TR", outFile: join(dir, "2.wav") },
    ]);
    expect(res).toHaveLength(2);
    expect(peak).toBe(2);
  });

  it("propagates the first error and stops starting new requests", async () => {
    let calls = 0;
    const client: TtsClient = {
      name: "bad",
      async synthesize() {
        calls++;
        throw new TtsUnavailableError("down");
      },
    };
    const engine = new EvrenTtsEngine(client, { voice: "ece", concurrency: 1 });
    const text = "Bir iki üç dört. Beş altı yedi sekiz. Dokuz on onbir oniki.";
    await expect(engine.synthesize([{ text, lang: "tr-TR", outFile: join(out(), "x.wav") }])).rejects.toBeInstanceOf(
      TtsUnavailableError,
    );
    expect(calls).toBe(1);
  });

  it("stops when aborted", async () => {
    const ac = new AbortController();
    ac.abort(new Error("cancelled"));
    const engine = new EvrenTtsEngine(fakeClient(), { voice: "ece" });
    await expect(
      engine.synthesize([{ text: "Bir iki üç dört.", lang: "tr-TR", outFile: join(out(), "x.wav") }], ac.signal),
    ).rejects.toThrow(/cancelled/);
  });

  it("rejects audio that is not decodable", async () => {
    const client: TtsClient = { name: "junk", synthesize: async () => ({ audio: new Uint8Array(100), sampleRate: 1 }) };
    const engine = new EvrenTtsEngine(client, { voice: "ece" });
    await expect(
      engine.synthesize([{ text: "Bir iki üç dört.", lang: "tr-TR", outFile: join(out(), "x.wav") }]),
    ).rejects.toThrow(/could not be decoded/);
  });
});

const sentenceOf = (n: number) => `${"kelime ".repeat(Math.ceil(n / 7)).slice(0, n - 1)}.`;

function toneClient(log: TtsRequest[]): TtsClient {
  return {
    name: "short",
    async synthesize(req) {
      log.push(req);
      return { audio: encodeWav(cat(silence(0.2, R), tone(0.5, R), silence(0.2, R)), R), sampleRate: R };
    },
  };
}

describe("over-long sentences", () => {
  it("keeps the default request size below the EVREN per-request limit", () => {
    expect(TTS_MAX_CHARS).toBe(800);
    expect(TTS_MAX_CHARS).toBeLessThan(MAX_TTS_CHARS);
  });

  it.each([
    [500, 1],
    [800, 1],
    [2000, 3],
    [9000, 12],
  ])("speaks a %i-character sentence in %i request(s), none above the limit", async (n, count) => {
    const text = sentenceOf(n);
    expect(text).toHaveLength(n);
    expect(splitSentences(text.split(" "), TTS_MAX_CHARS)).toHaveLength(count);
    const log: TtsRequest[] = [];
    const engine = new EvrenTtsEngine(toneClient(log), { voice: "deniz" });
    await engine.synthesize([{ text, lang: "tr-TR", outFile: join(out(), "n.wav") }]);
    expect(log).toHaveLength(count);
    expect(log.every((q) => q.text.length <= TTS_MAX_CHARS)).toBe(true);
    expect(log.map((q) => q.text).join(" ")).toBe(text);
  });

  it("honors a smaller maxChars and never exceeds the EVREN limit with a larger one", async () => {
    const text = sentenceOf(2000);
    const small: TtsRequest[] = [];
    await new EvrenTtsEngine(toneClient(small), { voice: "deniz", maxChars: 300 }).synthesize([
      { text, lang: "tr-TR", outFile: join(out(), "s.wav") },
    ]);
    expect(small).toHaveLength(splitSentences(text.split(" "), 300).length);
    expect(small.every((q) => q.text.length <= 300)).toBe(true);

    const big: TtsRequest[] = [];
    const huge = sentenceOf(9000);
    await new EvrenTtsEngine(toneClient(big), { voice: "deniz", maxChars: 100_000 }).synthesize([
      { text: huge, lang: "tr-TR", outFile: join(out(), "b.wav") },
    ]);
    expect(big).toHaveLength(3);
    expect(big.every((q) => q.text.length <= MAX_TTS_CHARS)).toBe(true);
  });

  it("rejects a single word longer than the limit without calling the TTS", async () => {
    const log: TtsRequest[] = [];
    const engine = new EvrenTtsEngine(toneClient(log), { voice: "deniz", maxChars: 50 });
    await expect(
      engine.synthesize([{ text: `Bir iki ${"x".repeat(60)} dört.`, lang: "tr-TR", outFile: join(out(), "w.wav") }]),
    ).rejects.toBeInstanceOf(TtsRequestError);
    expect(log).toHaveLength(0);
  });

  it("speaks a 9000-character sentence in 12 requests as one clip with monotonic word timing", async () => {
    const log: TtsRequest[] = [];
    const engine = new EvrenTtsEngine(toneClient(log), { voice: "deniz", sentenceGapS: 0.25 });
    const text = `${Array.from({ length: 1286 }, () => "kelime").join(" ")}.`;
    expect(text.length).toBe(9002);
    const words = text.split(" ");
    const expected = splitSentences(words, TTS_MAX_CHARS);
    expect(expected).toHaveLength(Math.ceil(1286 / 114));
    const outFile = join(out(), "long.wav");
    const [r] = await engine.synthesize([{ text, lang: "tr-TR", outFile }]);
    expect(log).toHaveLength(12);
    expect(log.every((q) => q.text.length <= TTS_MAX_CHARS)).toBe(true);
    expect(log.map((q) => q.text).join(" ")).toBe(text);

    expect(r.events).toHaveLength(words.length);
    r.events.forEach((e, i) => {
      expect(text.slice(e.charStart, e.charEnd)).toBe(words[i]);
      expect(e.end!).toBeGreaterThanOrEqual(e.start);
      if (i) expect(e.start).toBeGreaterThanOrEqual(r.events[i - 1].end!);
    });
    expect(r.events[0].start).toBeGreaterThanOrEqual(0);
    expect(r.events[words.length - 1].end!).toBeLessThanOrEqual(r.duration + 1e-6);
    expect(alignWords(words, r.events, r.duration)).toHaveLength(words.length);

    const clipS = 0.5;
    expect(r.duration).toBeLessThan(12 * (clipS + 2 * 0.04) + 0.01);
    expect(r.duration).toBeGreaterThan(12 * clipS - 0.01);
    expect(decodeWav(readFileSync(outFile)).samples.length / R).toBeCloseTo(r.duration, 3);
  });

  it("uses a per-line voice override for the request and the result", async () => {
    const log: TtsRequest[] = [];
    const engine = new EvrenTtsEngine(fakeClient(log), { voice: "deniz", sentenceGapS: 0.25 });
    expect(await engine.voiceFor("tr-TR", "kaan")).toBe("kaan");
    expect(await engine.voiceFor("tr-TR")).toBe("deniz");
    const dir = out();
    const [a, b] = await engine.synthesize([
      { text: "Merhaba dunya.", lang: "tr-TR", outFile: join(dir, "a.wav"), voice: "emre" },
      { text: "Selam dunya.", lang: "tr-TR", outFile: join(dir, "b.wav") },
    ]);
    expect(a.voice).toBe("emre");
    expect(b.voice).toBe("deniz");
    expect(log.map((q) => q.voice).sort()).toEqual(["deniz", "emre"]);
  });
});
