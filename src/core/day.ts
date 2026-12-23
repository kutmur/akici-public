const OFFSET_MS = 3 * 3600_000;

const fmt = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Istanbul",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function istanbulDay(d: Date): string {
  return fmt.format(d);
}

export function nextIstanbulMidnight(d: Date): Date {
  const local = d.getTime() + OFFSET_MS;
  const dayStart = Math.floor(local / 86_400_000) * 86_400_000;
  return new Date(dayStart + 86_400_000 - OFFSET_MS);
}
