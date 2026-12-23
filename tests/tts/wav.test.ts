import { describe, expect, it } from "vitest";
import { concatWithGaps, decodeWav, encodeWav, findPauses, trimSilence } from "../../src/server/tts/wav";
import { join, silence, tone } from "../support/audio";

const R = 16000;

describe("wav codec", () => {
  it("round-trips Int16 samples", () => {
    const s = tone(0.1, R);
    const d = decodeWav(encodeWav(s, R));
    expect(d.sampleRate).toBe(R);
    expect(Array.from(d.samples)).toEqual(Array.from(s));
  });

  it("walks past extra chunks such as LIST before data", () => {
    const s = tone(0.05, R);
    const plain = encodeWav(s, R);
    const list = new Uint8Array(8 + 6);
    list.set([..."LIST"].map((c) => c.charCodeAt(0)));
    new DataView(list.buffer).setUint32(4, 6, true);
    const out = new Uint8Array(plain.length + list.length);
    out.set(plain.subarray(0, 36), 0);
    out.set(list, 36);
    out.set(plain.subarray(36), 36 + list.length);
    const d = decodeWav(out);
    expect(d.samples.length).toBe(s.length);
    expect(d.samples[10]).toBe(s[10]);
  });

  it("tolerates a data size that overruns the file (streaming writers)", () => {
    const bytes = encodeWav(tone(0.05, R), R);
    new DataView(bytes.buffer, bytes.byteOffset).setUint32(40, 0xffffffff, true);
    expect(decodeWav(bytes).samples.length).toBe(Math.round(0.05 * R));
  });

  it("downmixes stereo and rejects non-WAV", () => {
    const stereo = new Uint8Array(44 + 8);
    const dv = new DataView(stereo.buffer);
    stereo.set(
      [..."RIFF"].map((c) => c.charCodeAt(0)),
      0,
    );
    stereo.set(
      [..."WAVEfmt "].map((c) => c.charCodeAt(0)),
      8,
    );
    dv.setUint32(16, 16, true);
    dv.setUint16(20, 1, true);
    dv.setUint16(22, 2, true);
    dv.setUint32(24, R, true);
    dv.setUint16(34, 16, true);
    stereo.set(
      [..."data"].map((c) => c.charCodeAt(0)),
      36,
    );
    dv.setUint32(40, 8, true);
    dv.setInt16(44, 100, true);
    dv.setInt16(46, 300, true);
    dv.setInt16(48, -50, true);
    dv.setInt16(50, -150, true);
    expect(Array.from(decodeWav(stereo).samples)).toEqual([200, -100]);
    expect(() => decodeWav(new Uint8Array(20))).toThrow(/Not a WAV/);
  });
});

describe("trimSilence", () => {
  it("removes lead and tail but keeps ~40 ms padding", () => {
    const s = join(silence(0.5, R), tone(1, R), silence(0.3, R));
    const t = trimSilence(s, R);
    expect(t.leadS).toBeCloseTo(0.46, 1);
    expect(t.trailS).toBeCloseTo(0.26, 1);
    expect(t.samples.length / R).toBeCloseTo(1.08, 1);
  });

  it("is relative to the clip's loudness (a quiet clip trims the same way)", () => {
    const s = join(silence(0.2, R), tone(0.5, R, 300), silence(0.2, R));
    expect(trimSilence(s, R).leadS).toBeCloseTo(0.16, 1);
  });

  it("returns an all-silent clip unchanged", () => {
    const s = silence(0.3, R);
    expect(trimSilence(s, R)).toEqual({ samples: s, leadS: 0, trailS: 0, voiced: false });
    expect(trimSilence(join(silence(0.2, R), tone(0.3, R)), R).voiced).toBe(true);
  });

  it("trims a DC-biased clip (offset 3000) by its speech, not its offset", () => {
    const biased = (a: Int16Array) => a.map((v) => v + 3000);
    const s = biased(join(silence(0.5, R), tone(0.5, R), silence(0.3, R)));
    const t = trimSilence(s, R);
    expect(t.voiced).toBe(true);
    expect(t.leadS).toBeCloseTo(0.46, 1);
    expect(trimSilence(biased(silence(0.3, R)), R).voiced).toBe(false);
  });

  it("honors options", () => {
    const s = join(silence(0.5, R), tone(0.5, R));
    expect(trimSilence(s, R, { paddingS: 0 }).leadS).toBeCloseTo(0.5, 2);
  });
});

describe("findPauses", () => {
  it("still finds pauses in a clip with DC offset 3000", () => {
    const s = join(tone(0.3, R), silence(0.4, R), tone(0.3, R)).map((v) => v + 3000);
    const p = findPauses(s, R);
    expect(p).toHaveLength(1);
    expect(p[0].start).toBeCloseTo(0.3, 1);
  });

  it("finds interior silences only", () => {
    const s = join(
      silence(0.3, R),
      tone(0.5, R),
      silence(0.2, R),
      tone(0.4, R),
      silence(0.5, R),
      tone(0.3, R),
      silence(0.3, R),
    );
    const p = findPauses(s, R);
    expect(p).toHaveLength(2);
    expect(p[0].start).toBeCloseTo(0.8, 1);
    expect(p[0].end).toBeCloseTo(1.0, 1);
    expect(p[1].start).toBeCloseTo(1.4, 1);
    expect(p[1].end).toBeCloseTo(1.9, 1);
  });

  it("ignores gaps shorter than the minimum, which is configurable", () => {
    const s = join(tone(0.3, R), silence(0.08, R), tone(0.3, R));
    expect(findPauses(s, R)).toEqual([]);
    expect(findPauses(s, R, { minPauseS: 0.05 })).toHaveLength(1);
  });

  it("returns nothing for silence", () => {
    expect(findPauses(silence(1, R), R)).toEqual([]);
  });
});

describe("concatWithGaps", () => {
  it("places clips with gaps between them and reports offsets", () => {
    const a = tone(0.5, R);
    const b = tone(0.25, R);
    const { samples, offsets } = concatWithGaps([a, b], R, 0.25);
    expect(samples.length / R).toBeCloseTo(1.0);
    expect(offsets[0]).toEqual({ start: 0, end: 0.5 });
    expect(offsets[1].start).toBeCloseTo(0.75);
    expect(offsets[1].end).toBeCloseTo(1.0);
    expect(samples[Math.round(0.6 * R)]).toBe(0);
    expect(samples[Math.round(0.8 * R)]).toBe(b[Math.round(0.05 * R)]);
  });

  it("handles one clip and none", () => {
    expect(concatWithGaps([tone(0.1, R)], R, 1).samples.length).toBe(Math.round(0.1 * R));
    expect(concatWithGaps([], R, 1).samples.length).toBe(0);
  });
});
