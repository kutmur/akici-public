import { describe, expect, it } from "vitest";
import { createPlayedTracker, type PlayedTracker } from "../../src/app/played-tracker";

function run(tr: PlayedTracker, from: number, seconds: number, stepS = 0.1, wall0 = 0): { t: number; wall: number } {
  let t = from;
  let wall = wall0;
  const n = Math.round(seconds / stepS);
  for (let i = 0; i < n; i++) {
    t += stepS;
    wall += stepS * 1000;
    tr.tick(t, true, wall);
  }
  return { t, wall };
}

describe("createPlayedTracker", () => {
  it("counts continuous playback", () => {
    const tr = createPlayedTracker(100);
    tr.state(true, 0);
    tr.tick(0, true, 0);
    run(tr, 0, 3);
    expect(tr.playedS).toBeCloseTo(3, 5);
  });

  it("drops a forward seek larger than a second", () => {
    const tr = createPlayedTracker(100);
    tr.tick(0, true, 0);
    const { t, wall } = run(tr, 0, 2);
    tr.tick(t + 40, true, wall + 100);
    expect(tr.playedS).toBeCloseTo(2, 5);
    run(tr, t + 40, 1, 0.1, wall + 100);
    expect(tr.playedS).toBeCloseTo(3, 5);
  });

  it("ignores backward seeks", () => {
    const tr = createPlayedTracker(100);
    tr.tick(10, true, 0);
    tr.tick(10.1, true, 100);
    tr.tick(2, true, 200);
    expect(tr.playedS).toBeCloseTo(0.1, 5);
    tr.tick(2.1, true, 300);
    expect(tr.playedS).toBeCloseTo(0.2, 5);
  });

  it("does not count while paused and does not count the gap after resume", () => {
    const tr = createPlayedTracker(100);
    tr.tick(0, true, 0);
    const a = run(tr, 0, 2);
    expect(tr.state(false, a.t)).toBe("paused");
    tr.tick(a.t, false, a.wall + 5000);
    expect(tr.state(true, a.t)).toBeNull();
    tr.tick(a.t, true, a.wall + 20_000);
    run(tr, a.t, 1, 0.1, a.wall + 20_000);
    expect(tr.playedS).toBeCloseTo(3, 5);
  });

  it("counts a long background tick that matches wall-clock time", () => {
    const tr = createPlayedTracker(100);
    tr.tick(0, true, 0);
    run(tr, 0, 1);
    const before = tr.playedS;
    tr.tick(1 + 8, true, 1000 + 8000);
    expect(tr.playedS - before).toBeCloseTo(8, 5);
  });

  it("counts a long tick within 0.5 s of wall-clock and drops one outside it", () => {
    const tr = createPlayedTracker(100);
    tr.tick(0, true, 0);
    tr.tick(5, true, 5400);
    expect(tr.playedS).toBeCloseTo(5, 5);
    tr.tick(15, true, 5400 + 5000);
    expect(tr.playedS).toBeCloseTo(5, 5);
  });

  it("emits progress each time five more seconds were played", () => {
    const tr = createPlayedTracker(100);
    tr.tick(0, true, 0);
    let due = 0;
    let t = 0;
    for (let i = 0; i < 120; i++) {
      t += 0.1;
      if (tr.tick(t, true, i * 100 + 100)) {
        due++;
        tr.markProgress();
      }
    }
    expect(due).toBe(2);
  });

  it("ends only when enough was played, using min(30, half the duration)", () => {
    const short = createPlayedTracker(20);
    short.tick(0, true, 0);
    short.tick(0.5, true, 500);
    expect(short.state(false, 20)).toBe("paused");

    const ok = createPlayedTracker(20);
    ok.tick(0, true, 0);
    run(ok, 0, 10.5);
    expect(ok.state(false, 20)).toBe("ended");

    const mid = createPlayedTracker(20);
    mid.tick(0, true, 0);
    run(mid, 0, 10);
    expect(mid.state(false, 12)).toBe("paused");

    const long = createPlayedTracker(300);
    long.tick(0, true, 0);
    run(long, 0, 29);
    expect(long.state(false, 300)).toBe("paused");
    const more = createPlayedTracker(300);
    more.tick(0, true, 0);
    run(more, 0, 30.5);
    expect(more.state(false, 300)).toBe("ended");
  });

  it("a seek to the end right after loading does not count as ended", () => {
    const tr = createPlayedTracker(20);
    tr.tick(0, true, 0);
    tr.tick(20, true, 50);
    expect(tr.state(false, 20)).toBe("paused");
  });
});
