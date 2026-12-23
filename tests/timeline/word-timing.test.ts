import { describe, expect, it } from "vitest";
import { alignWords } from "../../src/timeline/align";
import { estimateSentenceEvents, wordWeight } from "../../src/timeline/word-timing";

const words = "Merhaba dünya, bugün hava çok güzel. Yarın yağmur yağacak galiba.".split(" ");

describe("estimateSentenceEvents", () => {
  it("gives every word one monotonic event with global offsets and stays in the window", () => {
    const ev = estimateSentenceEvents(words, { startWord: 6, endWord: 10 }, { start: 4, end: 6 }, []);
    expect(ev).toHaveLength(4);
    const joined = words.join(" ");
    ev.forEach((e, i) => expect(joined.slice(e.charStart, e.charEnd)).toBe(words[6 + i]));
    expect(ev[0].start).toBe(4);
    expect(ev.at(-1)!.end).toBeCloseTo(6);
    ev.forEach((e, i) => {
      expect(e.end!).toBeGreaterThanOrEqual(e.start);
      if (i) expect(e.start).toBeCloseTo(ev[i - 1].end!);
    });
  });

  it("without pauses distributes time purely by weight", () => {
    const ev = estimateSentenceEvents(["aa", "bbbb"], { startWord: 0, endWord: 2 }, { start: 0, end: 3 }, []);
    expect(ev[0].end).toBeCloseTo(1);
    expect(ev[1].end).toBeCloseTo(3);
  });

  it("counts punctuation and enforces a minimum weight", () => {
    expect(wordWeight("—")).toBe(1.5);
    expect(wordWeight("abc,")).toBe(3.5);
    expect(wordWeight("abc")).toBe(3);
  });

  it("aligns a heard pause with the comma word", () => {
    const sentence = { startWord: 0, endWord: 6 };
    const window = { start: 0, end: 4 };
    const plain = estimateSentenceEvents(words, sentence, window, []);
    const withPause = estimateSentenceEvents(words, sentence, window, [{ start: 0.9, end: 1.3 }]);

    expect(withPause[1].end).toBeCloseTo(0.9);
    expect(withPause[2].start).toBeCloseTo(1.3);
    expect(withPause[1].end).not.toBeCloseTo(plain[1].end!);
    expect(withPause.at(-1)!.end).toBeCloseTo(4);
  });

  it("ignores pauses that match no candidate and extras, and keeps order", () => {
    const sentence = { startWord: 0, endWord: 6 };
    const ev = estimateSentenceEvents(words, sentence, { start: 0, end: 4 }, [
      { start: 3.0, end: 3.3 },
      { start: 1.5, end: 1.8 },
    ]);
    expect(ev[1].end).toBeCloseTo(1.5);
    expect(ev[2].start).toBeCloseTo(1.8);
    ev.forEach((e, i) => {
      if (i) expect(e.start).toBeGreaterThanOrEqual(ev[i - 1].start);
    });
  });

  it("ignores pauses outside the window", () => {
    const ev = estimateSentenceEvents(words, { startWord: 0, endWord: 6 }, { start: 0, end: 4 }, [
      { start: 9, end: 10 },
    ]);
    const plain = estimateSentenceEvents(words, { startWord: 0, endWord: 6 }, { start: 0, end: 4 }, []);
    expect(ev).toEqual(plain);
  });

  it("matches several pauses in order", () => {
    const w = "bir, iki, üç dört beş".split(" ");
    const ev = estimateSentenceEvents(w, { startWord: 0, endWord: 5 }, { start: 0, end: 5 }, [
      { start: 0.8, end: 1.2 },
      { start: 2.0, end: 2.4 },
    ]);
    expect(ev[0].end).toBeCloseTo(0.8);
    expect(ev[1].start).toBeCloseTo(1.2);
    expect(ev[1].end).toBeCloseTo(2.0);
    expect(ev[2].start).toBeCloseTo(2.4);
  });

  it("combines with alignWords for a whole line", () => {
    const a = estimateSentenceEvents(words, { startWord: 0, endWord: 6 }, { start: 0, end: 3 }, []);
    const b = estimateSentenceEvents(words, { startWord: 6, endWord: 10 }, { start: 3.25, end: 5 }, []);
    const timings = alignWords(words, [...a, ...b], 5);
    expect(timings).toHaveLength(10);
    expect(timings[6].start).toBeCloseTo(3.25);
  });

  it("copes with a zero-length window", () => {
    const ev = estimateSentenceEvents(["a", "b"], { startWord: 0, endWord: 2 }, { start: 1, end: 1 }, []);
    expect(ev.map((e) => [e.start, e.end])).toEqual([
      [1, 1],
      [1, 1],
    ]);
  });
});
