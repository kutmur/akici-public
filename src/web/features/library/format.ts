export interface LibraryItem {
  slug: string;
  title: string;
  createdAt: number;
  durationS: number;
}

export function formatDuration(s: number): string {
  const t = Math.max(0, Math.round(s));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
}

const UNITS: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ["year", 31536000],
  ["month", 2592000],
  ["week", 604800],
  ["day", 86400],
  ["hour", 3600],
  ["minute", 60],
];

export function relativeDate(ms: number, now: number, lang: string, justNow: string): string {
  const diff = Math.round((ms - now) / 1000);
  const abs = Math.abs(diff);
  if (abs < 60) return justNow;
  const rtf = new Intl.RelativeTimeFormat(lang, { numeric: "auto" });
  for (const [unit, secs] of UNITS) {
    if (abs >= secs) return rtf.format(Math.trunc(diff / secs), unit);
  }
  return justNow;
}

export function hashHue(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return (h >>> 0) % 360;
}

const TONES = [190, 175, 160, 28, 18, 38];
export function posterTone(id: string): { hue: number; from: string; to: string } {
  const hue = TONES[hashHue(id) % TONES.length]!;
  return { hue, from: `hsl(${hue} 28% 16%)`, to: `hsl(${(hue + 14) % 360} 22% 8%)` };
}
