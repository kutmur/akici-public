import { describe, expect, it } from "vitest";
import { expectsScenes, sceneSampleTimes } from "../../../src/server/pipeline/stages/scene-sampling";

describe("sceneSampleTimes", () => {
  it("samples start and midpoint of scene slides only", () => {
    const slides = [
      { start: 0, end: 4, type: "intro" },
      { start: 4, end: 10, type: "scene" },
    ];
    expect(sceneSampleTimes({ duration: 10, slides })).toEqual([4, 7]);
    expect(expectsScenes({ duration: 10, slides })).toBe(true);
  });
  it("uses every slide when kinds are unknown, and says when no slides", () => {
    expect(
      sceneSampleTimes({
        duration: 6,
        slides: [
          { start: 0, end: 2 },
          { start: 2, end: 6 },
        ],
      }),
    ).toEqual([0, 1, 2, 4]);
    expect(sceneSampleTimes({ duration: 5, says: [{ start: 1, end: 3 }] })).toEqual([1, 2]);
    expect(expectsScenes({ duration: 5 })).toBe(false);
  });
  it("clamps into the timeline", () => {
    expect(sceneSampleTimes({ duration: 5, slides: [{ start: 5, end: 5 }] })).toEqual([4.99]);
  });
});
