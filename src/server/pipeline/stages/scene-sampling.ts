export interface TimeRange {
  start: number;
  end: number;
  type?: string;
}

export interface HookShape {
  duration: number;
  slides?: TimeRange[];
  says?: TimeRange[];
}

const clamp = (t: number, duration: number) => Math.min(Math.max(t, 0), Math.max(duration - 0.01, 0));

export function sceneSampleTimes(hook: HookShape): number[] {
  const slides = hook.slides ?? [];
  const scenes = slides.filter((s) => s.type === "scene");
  const ranges = scenes.length ? scenes : slides.length ? slides : (hook.says ?? []);
  const times = new Set<number>();
  for (const r of ranges) {
    times.add(clamp(r.start, hook.duration));
    times.add(clamp((r.start + r.end) / 2, hook.duration));
  }
  return [...times].sort((a, b) => a - b);
}

export function expectsScenes(hook: HookShape): boolean {
  return (hook.slides ?? []).some((s) => s.type === "scene");
}
