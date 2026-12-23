export interface PlayerClock {
  readonly playing: boolean;
  time(): number;
  play(): void;
  pause(): void;
  seek(t: number): void;
}

export class WallClock implements PlayerClock {
  private base = 0;
  private startedAt = 0;
  playing = false;

  constructor(private readonly now: () => number = () => performance.now() / 1000) {}

  time(): number {
    return this.playing ? this.base + (this.now() - this.startedAt) : this.base;
  }
  play(): void {
    if (this.playing) return;
    this.startedAt = this.now();
    this.playing = true;
  }
  pause(): void {
    if (!this.playing) return;
    this.base = this.time();
    this.playing = false;
  }
  seek(t: number): void {
    this.base = t;
    if (this.playing) this.startedAt = this.now();
  }
}
