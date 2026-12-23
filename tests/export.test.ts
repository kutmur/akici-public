import { describe, expect, it } from "vitest";
import { buildCaptions, toVtt, windowCaptions } from "../scripts/export/captions";
import { frameTimes, parseTime } from "../scripts/export/frames";
import { mixClips, resample } from "../scripts/export/mix";
import { encodeWav, readWav, wavDuration } from "../src/server/tts/wav";

const words = (text: string, start = 0, step = 0.5) =>
  text.split(" ").map((t, i) => ({ text: t, start: start + i * step, end: start + i * step + step * 0.8 }));

describe("wav round trip", () => {
  it("encodes and decodes mono 16-bit PCM", () => {
    const samples = Float32Array.from([0, 0.5, -0.5, 1, -1, 2]);
    const pcm = readWav(encodeWav({ sampleRate: 16000, samples }));
    expect(pcm.sampleRate).toBe(16000);
    expect([...pcm.samples].map((v) => +v.toFixed(3))).toEqual([0, 0.5, -0.5, 1, -1, 1]);
    expect(wavDuration(encodeWav({ sampleRate: 16000, samples: new Float32Array(8000) }))).toBeCloseTo(0.5);
  });
});

describe("mixClips", () => {
  const tone = (n: number, v: number) => ({ sampleRate: 10, samples: new Float32Array(n).fill(v) });

  it("places each clip at its start and pads the rest with silence", () => {
    const out = mixClips(
      [
        { at: 0.2, pcm: tone(3, 0.5) },
        { at: 0.8, pcm: tone(5, 0.25) },
      ],
      1,
      10,
    );
    expect([...out.samples]).toEqual([0, 0, 0.5, 0.5, 0.5, 0, 0, 0, 0.25, 0.25]);
  });

  it("cuts clips that start before or run past the window", () => {
    const out = mixClips([{ at: -0.2, pcm: tone(4, 1) }], 0.5, 10);
    expect([...out.samples]).toEqual([1, 1, 0, 0, 0]);
  });

  it("resamples to the output rate", () => {
    const up = resample({ sampleRate: 2, samples: Float32Array.from([0, 1]) }, 4);
    expect([...up.samples]).toEqual([0, 0.5, 1, 1]);
  });
});

describe("captions", () => {
  it("breaks at sentence ends and at the word limit, with times from the words", () => {
    const long = "a b c d e f g h i j k l";
    const caps = buildCaptions([words(`One two three. ${long} m`)]);
    expect(caps.map((c) => c.text)).toEqual(["One two three.", long, "m"]);
    expect(caps[0].start).toBe(0);
    expect(caps[0].end).toBeCloseTo(1.4);
    expect(caps[1].start).toBe(1.5);
  });

  it("keeps a short cue on screen but never over the next one", () => {
    const caps = buildCaptions([[{ text: "Hi.", start: 0, end: 0.2 }], [{ text: "Next", start: 0.5, end: 0.9 }]]);
    expect(caps[0].end).toBe(0.5);
    expect(caps[1].end).toBeCloseTo(1.3);
  });

  it("shifts captions into an export window and writes WebVTT", () => {
    const caps = windowCaptions(
      [
        { start: 1, end: 3, text: "a" },
        { start: 4, end: 5, text: "b" },
        { start: 70, end: 75.5, text: "c" },
      ],
      2,
      80,
    );
    expect(caps.map((c) => [c.start, c.end])).toEqual([
      [0, 1],
      [2, 3],
      [68, 73.5],
    ]);
    expect(toVtt(caps)).toContain("00:01:08.000 --> 00:01:13.500\nc\n");
    expect(toVtt(caps).startsWith("WEBVTT\n\n")).toBe(true);
  });
});

describe("frames", () => {
  it("lists one time per frame for the window", () => {
    expect(frameTimes(1, 1.1, 30)).toEqual([1, 1.033333, 1.066667]);
    expect(frameTimes(0, 92.8, 30)).toHaveLength(2784);
  });

  it("reads m:ss and plain seconds", () => {
    expect(parseTime("1:05.5")).toBe(65.5);
    expect(parseTime("12")).toBe(12);
    expect(() => parseTime("abc")).toThrow();
  });
});
