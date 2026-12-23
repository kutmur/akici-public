import { describe, expect, it } from "vitest";
import { silentWav, wavDuration } from "../src/server/tts/wav";
import { parseExplainer } from "../src/markup/parse";
import { NarrationClock, type AudioLike } from "../src/player/narration-clock";
import { alignWords } from "../src/timeline/align";
import { buildTimeline, compileTimeline } from "../src/timeline/compile";
import { CachedVoice, spokenWords, type VoiceManifest } from "../src/timeline/voice";
import { spokenText } from "../src/timeline/tts-text";
import { voiceKey } from "../src/timeline/voice-key";

describe("alignWords", () => {
  const words = ["The", "balancer", "picks,", "fast."];

  it("maps word-level events (start-only events) onto the narration words", () => {
    const events = [
      { charStart: 0, charEnd: 3, start: 0.1 },
      { charStart: 4, charEnd: 12, start: 0.3 },
      { charStart: 13, charEnd: 18, start: 0.9 },
      { charStart: 20, charEnd: 24, start: 1.4 },
    ];
    expect(alignWords(words, events, 2)).toEqual([
      { start: 0.1, end: 0.3 },
      { start: 0.3, end: 0.9 },
      { start: 0.9, end: 1.4 },
      { start: 1.4, end: 2 },
    ]);
  });

  it("maps character-level events (ElevenLabs style) onto words", () => {
    const text = words.join(" ");
    const events = [...text].map((_, i) => ({ charStart: i, charEnd: i + 1, start: i * 0.1, end: i * 0.1 + 0.1 }));
    const out = alignWords(words, events, 3);
    expect(out[1]).toEqual({ start: 0.4, end: 1.2 });
    expect(out[3]).toEqual({ start: 2, end: 2.5 });
  });

  it("gives words the engine skipped the previous word's end, and stays in order", () => {
    const out = alignWords(
      ["A", "→", "B"],
      [
        { charStart: 0, charEnd: 1, start: 0, end: 0.4 },
        { charStart: 4, charEnd: 5, start: 0.6, end: 1 },
      ],
      1.2,
    );
    expect(out).toEqual([
      { start: 0, end: 0.4 },
      { start: 0.4, end: 0.4 },
      { start: 0.6, end: 1 },
    ]);
  });

  it("merges an engine that splits one word into two events", () => {
    const out = alignWords(
      ["an", "MP4", "file"],
      [
        { charStart: 0, charEnd: 2, start: 0 },
        { charStart: 3, charEnd: 5, start: 0.3 },
        { charStart: 5, charEnd: 6, start: 0.6 },
        { charStart: 7, charEnd: 11, start: 1 },
      ],
      1.5,
    );
    expect(out[1]).toEqual({ start: 0.3, end: 1 });
  });
});

describe("voiceKey", () => {
  it("depends on language and words only", () => {
    expect(voiceKey("en-US", "hello there")).toBe(voiceKey("EN-us", "hello there"));
    expect(voiceKey("en-US", "hello there")).not.toBe(voiceKey("en-GB", "hello there"));
    expect(voiceKey("en-US", "hello there")).toMatch(/^[0-9a-f]{14}$/);
  });
});

const EX = parseExplainer(`
<item anchor="intro" title="T" text="x"></item>
<say lang="en-US" title="a" text="[One](#intro) two three."/>
<say lang="en-US" title="b" text="[Four](#intro) five."/>`);

describe("CachedVoice", () => {
  const [a] = EX.slides[0].says;
  const words = spokenWords(a);
  const manifest: VoiceManifest = {
    version: 1,
    entries: {
      [voiceKey(a.lang, words.join(" "))]: {
        audio: "k1.wav",
        words: [
          { start: 0.1, end: 0.4 },
          { start: 0.4, end: 0.8 },
          { start: 0.8, end: 1.5 },
        ],
        duration: 1.7,
        engine: "evren",
        voice: "Microsoft Zira Desktop",
        lang: "en-US",
        text: words.join(" "),
      },
    },
  };

  it("serves cached lines with audio and falls back to simulated timing for the rest", async () => {
    const voice = new CachedVoice(manifest, "/voice/");
    const tl = await buildTimeline(EX, voice);
    expect(tl.says[0].audioUrl).toBe("/voice/k1.wav");
    expect(tl.says[0].end - tl.says[0].start).toBeCloseTo(1.7);
    expect(tl.says[1].audioUrl).toBeUndefined();
    expect(voice.stats).toEqual({ voiced: 1, missing: 1 });
    expect([...voice.voices]).toEqual(["Microsoft Zira Desktop"]);
  });

  it("finds audio for a say via the spokenText key", async () => {
    const say = { ...a, text: "[Hello](#a) big world" };
    const tagged = spokenText(say.text);
    expect(tagged).toBe("Hello big world");
    const m: VoiceManifest = {
      version: 1,
      entries: {
        [voiceKey(say.lang, tagged)]: {
          audio: "t.mp3",
          words: [
            { start: 0, end: 0.3 },
            { start: 0.3, end: 0.6 },
            { start: 0.6, end: 1 },
          ],
          duration: 1,
          engine: "evren",
          voice: "v",
          lang: "en-US",
          text: tagged,
        },
      },
    };
    const voice = new CachedVoice(m, "/voice/");
    const out = await voice.voice(say);
    expect(out.audioUrl).toBe("/voice/t.mp3");
    expect(voice.stats).toEqual({ voiced: 1, missing: 0 });
  });

  it("resolves relative, absolute-path and absolute-URL audio against the manifest", async () => {
    const [key] = Object.keys(manifest.entries);
    const withAudio = (audio: string): VoiceManifest => ({
      version: 1,
      entries: { [key!]: { ...manifest.entries[key!]!, audio } },
    });
    const say = a;
    const urlFor = async (base: string, audio: string) =>
      (await new CachedVoice(withAudio(audio), base).voice(say)).audioUrl;
    expect(await urlFor("/voice/", "abc.wav")).toBe("/voice/abc.wav");
    expect(await urlFor("https://cdn.example/v/voice/", "abc.wav")).toBe("https://cdn.example/v/voice/abc.wav");
    expect(await urlFor("/voice/", "https://cdn.example/voice/abc.mp3")).toBe("https://cdn.example/voice/abc.mp3");
    expect(await urlFor("/voice/", "/files/voice/abc.mp3")).toBe("/files/voice/abc.mp3");
  });

  it("resolves a root-relative audio entry to the API origin when the manifest url is absolute", async () => {
    const [key] = Object.keys(manifest.entries);
    const m: VoiceManifest = {
      version: 1,
      entries: { [key!]: { ...manifest.entries[key!]!, audio: "/files/voice/abc.mp3" } },
    };
    const fetchFn = (async () => new Response(JSON.stringify(m), { status: 200 })) as unknown as typeof fetch;
    const voice = await CachedVoice.load("https://api.example.com/files/jobs/j1/voice-manifest.json", fetchFn);
    expect((await voice.voice(a)).audioUrl).toBe("https://api.example.com/files/voice/abc.mp3");
  });

  it("derives the base from an absolute manifest URL", async () => {
    const fetchFn = (async () => new Response(JSON.stringify(manifest), { status: 200 })) as unknown as typeof fetch;
    const voice = await CachedVoice.load("https://cdn.example/j1/manifest.json?x=1/2", fetchFn);
    expect((await voice.voice(a)).audioUrl).toBe("https://cdn.example/j1/k1.wav");
  });

  it("treats a missing or non-JSON manifest as no cache", async () => {
    const html = (async () => new Response("<!doctype html>", { status: 200 })) as unknown as typeof fetch;
    const voice = await CachedVoice.load("/voice/manifest.json", html);
    expect(voice.available).toBe(false);
  });
});

class FakeAudio implements AudioLike {
  currentTime = 0;
  paused = true;
  readyState = 4;
  muted = false;
  plays = 0;
  play() {
    this.paused = false;
    this.plays++;
  }
  pause() {
    this.paused = true;
  }
}

describe("NarrationClock", () => {
  const tl = compileTimeline(EX, [
    {
      words: [
        { start: 0, end: 1 },
        { start: 1, end: 2 },
        { start: 2, end: 3 },
      ],
      duration: 3,
      audioUrl: "a.wav",
    },
    {
      words: [
        { start: 0, end: 1 },
        { start: 1, end: 2 },
      ],
      duration: 2,
      audioUrl: "b.wav",
    },
  ]);
  const setup = () => {
    let now = 0;
    const audios: FakeAudio[] = [];
    const clock = new NarrationClock(
      tl.says,
      () => {
        const a = new FakeAudio();
        audios.push(a);
        return a;
      },
      () => now,
    );
    return {
      clock,
      audios,
      advance: (dt: number) => {
        now += dt;
      },
    };
  };

  it("starts the line's audio on play and follows it while it speaks", () => {
    const { clock, audios, advance } = setup();
    clock.play();
    expect(audios[0].paused).toBe(false);
    advance(1);
    audios[0].currentTime = 0.8;
    expect(clock.time()).toBeCloseTo(0.8);
  });

  it("hands over to the next line's audio after the gap", () => {
    const { clock, audios, advance } = setup();
    clock.play();
    advance(3.1);
    audios[0].currentTime = 3;
    audios[0].pause();
    clock.time();
    expect(audios[1].paused).toBe(true);
    advance(0.3);
    const t = clock.time();
    expect(t).toBeGreaterThanOrEqual(tl.says[1].start);
    expect(audios[1].paused).toBe(false);
    expect(audios[1].currentTime).toBeCloseTo(t - tl.says[1].start);
  });

  it("seeks the audio to the matching offset and stops it on pause", () => {
    const { clock, audios } = setup();
    clock.play();
    clock.seek(tl.says[1].start + 0.5);
    expect(audios[0].paused).toBe(true);
    expect(audios[1].currentTime).toBeCloseTo(0.5);
    clock.pause();
    expect(audios[1].paused).toBe(true);
  });

  it("mutes every line", () => {
    const { clock, audios } = setup();
    clock.setMuted(true);
    expect(audios.every((a) => a.muted)).toBe(true);
  });
});

describe("wav helpers", () => {
  it("writes silence whose header reports the right length", () => {
    expect(wavDuration(silentWav(1.5))).toBeCloseTo(1.5);
  });
});
