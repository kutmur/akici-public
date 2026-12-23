import type { SayTrack } from "../timeline/compile";
import { WallClock, type PlayerClock } from "./clock";

export interface AudioLike {
  currentTime: number;
  readonly paused: boolean;
  readonly readyState: number;
  muted: boolean;
  play(): Promise<void> | void;
  pause(): void;
}

const HAVE_CURRENT_DATA = 2;

const MAX_DRIFT = 0.04;

export class NarrationClock implements PlayerClock {
  private wall: WallClock;
  private audios = new Map<number, AudioLike>();
  private active = -1;
  private mutedValue = false;

  constructor(
    private readonly says: SayTrack[],
    private readonly makeAudio: (url: string) => AudioLike = (url) => {
      const a = new Audio(url);
      a.preload = "auto";
      return a;
    },
    now?: () => number,
  ) {
    this.wall = new WallClock(now);
    says.forEach((s, i) => {
      if (s.audioUrl) this.audios.set(i, this.makeAudio(s.audioUrl));
    });
  }

  get playing(): boolean {
    return this.wall.playing;
  }

  get muted(): boolean {
    return this.mutedValue;
  }

  setMuted(muted: boolean): void {
    this.mutedValue = muted;
    this.audios.forEach((a) => {
      a.muted = muted;
    });
  }

  time(): number {
    let t = this.wall.time();
    if (!this.wall.playing) return t;
    const audio = this.audios.get(this.active);
    if (audio && !audio.paused && audio.readyState >= HAVE_CURRENT_DATA) {
      const fromAudio = this.says[this.active].start + audio.currentTime;
      if (Math.abs(fromAudio - t) > MAX_DRIFT) {
        this.wall.seek(fromAudio);
        t = fromAudio;
      }
    }
    this.sync(t);
    return t;
  }

  play(): void {
    this.wall.play();
    this.sync(this.wall.time());
  }

  pause(): void {
    this.wall.pause();
    this.stopActive();
  }

  seek(t: number): void {
    this.wall.seek(t);
    this.stopActive();
    if (this.wall.playing) this.sync(t);
  }

  private sync(t: number): void {
    const index = this.sayIndexAt(t);
    if (index === this.active) return;
    this.stopActive();
    const audio = this.audios.get(index);
    if (!audio) return;
    this.active = index;
    audio.muted = this.mutedValue;
    audio.currentTime = Math.max(0, t - this.says[index].start);
    void Promise.resolve(audio.play()).catch(() => {});
  }

  private stopActive(): void {
    this.audios.get(this.active)?.pause();
    this.active = -1;
  }

  private sayIndexAt(t: number): number {
    for (let i = 0; i < this.says.length; i++) {
      const s = this.says[i];
      if (t >= s.start && t < s.end) return this.audios.has(i) ? i : -1;
    }
    return -1;
  }
}
