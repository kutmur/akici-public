
export function frameTimes(from: number, to: number, fps: number): number[] {
  const count = Math.max(0, Math.round((to - from) * fps));
  return Array.from({ length: count }, (_, i) => +(from + i / fps).toFixed(6));
}


export function parseTime(value: string): number {
  const parts = value.split(":").map(Number);
  if (!parts.length || parts.some(n => !Number.isFinite(n) || n < 0)) throw new Error(`Not a time: "${value}"`);
  return parts.reduce((acc, n) => acc * 60 + n, 0);
}

export const fmtDuration = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;
