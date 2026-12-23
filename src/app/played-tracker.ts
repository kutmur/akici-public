import { feedbackThresholdS } from "../shared/feedback";

export const PROGRESS_STEP_S = 5;
export const MAX_TICK_S = 1;
export const WALL_TOLERANCE_S = 0.5;
export const END_EPSILON_S = 0.05;

export type StateEvent = "paused" | "ended";

export interface PlayedTracker {
  readonly playedS: number;
  tick(t: number, playing: boolean, nowMs: number): boolean;
  state(playing: boolean, t: number): StateEvent | null;
  markProgress(): void;
}

export function createPlayedTracker(durationS: number): PlayedTracker {
  let played = 0;
  let posted = 0;
  let lastT: number | null = null;
  let lastWall = 0;

  return {
    get playedS() {
      return played;
    },
    tick(t, playing, nowMs) {
      if (!playing) {
        lastT = null;
        return false;
      }
      const prevT = lastT;
      const prevWall = lastWall;
      lastT = t;
      lastWall = nowMs;
      if (prevT === null) return false;
      const dt = t - prevT;
      if (dt <= 0) return false;
      if (dt > MAX_TICK_S) {
        const wall = (nowMs - prevWall) / 1000;
        if (Math.abs(dt - wall) > WALL_TOLERANCE_S) return false;
      }
      played += dt;
      return played - posted >= PROGRESS_STEP_S;
    },
    state(playing, t) {
      lastT = null;
      if (playing) return null;
      const atEnd = t >= durationS - END_EPSILON_S;
      return atEnd && played >= feedbackThresholdS(durationS) ? "ended" : "paused";
    },
    markProgress() {
      posted = played;
    },
  };
}
