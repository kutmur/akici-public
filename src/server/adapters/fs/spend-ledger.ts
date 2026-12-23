import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { istanbulDay } from "../../../core/day";
import { CapacityExhaustedError } from "../../../core/errors";
import type { Clock, SpendLedger } from "../../../core/ports";

interface DayState {
  usd: number;
  cr: number;
  reserved: Record<string, Reservation>;
}
interface Reservation {
  usd: number;

  at: number;
}
interface State {
  days: Record<string, DayState>;
}

export interface FileSpendLedgerOptions {
  file: string;
  capUsd: number;
  capCr?: number;
  clock: Clock;
}

const KEEP_DAYS = 7;

const RESERVATION_TTL_MS = 6 * 60 * 60 * 1000;

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0;
}

function parseReservation(v: unknown, nowMs: number): Reservation {
  if (typeof v === "object" && v !== null) {
    const r = v as { usd?: unknown; at?: unknown };
    return { usd: num(r.usd), at: num(r.at) || nowMs };
  }
  return { usd: num(v), at: nowMs };
}

function parseState(raw: unknown, nowMs: number): State {
  const days: Record<string, DayState> = {};
  const src = typeof raw === "object" && raw !== null ? (raw as { days?: unknown }).days : undefined;
  if (typeof src === "object" && src !== null) {
    for (const [k, v] of Object.entries(src)) {
      if (typeof v !== "object" || v === null) continue;
      const d = v as { usd?: unknown; cr?: unknown; reserved?: unknown };
      const reserved: Record<string, Reservation> = {};
      if (typeof d.reserved === "object" && d.reserved !== null) {
        for (const [id, r] of Object.entries(d.reserved)) {
          const res = parseReservation(r, nowMs);
          if (nowMs - res.at <= RESERVATION_TTL_MS) reserved[id] = res;
        }
      }
      days[k] = { usd: num(d.usd), cr: num(d.cr), reserved };
    }
  }
  return { days };
}

export class FileSpendLedger implements SpendLedger {
  private state?: State;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly o: FileSpendLedgerOptions) {
    if (!o.file.trim()) throw new Error("FileSpendLedger needs a non-empty file path");
  }

  private today(): string {
    return istanbulDay(new Date(this.o.clock.now()));
  }

  private run<T>(fn: (s: State, day: string) => Promise<T>): Promise<T> {
    const next = this.queue.then(async () => fn(await this.load(), this.today()));
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async load(): Promise<State> {
    if (this.state) return this.state;
    try {
      this.state = parseState(JSON.parse(await readFile(this.o.file, "utf8")), this.o.clock.now());
    } catch {
      this.state = { days: {} };
    }
    return this.state;
  }

  private async save(s: State, today: string): Promise<void> {
    const keep = Object.keys(s.days)
      .sort()
      .filter((d) => d <= today)
      .slice(-KEEP_DAYS);
    for (const d of Object.keys(s.days)) if (!keep.includes(d) && d <= today) delete s.days[d];
    await mkdir(dirname(this.o.file), { recursive: true });
    const tmp = `${this.o.file}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(s, null, 2));
    await rename(tmp, this.o.file);
  }

  private dayOf(s: State, day: string): DayState {
    return (s.days[day] ??= { usd: 0, cr: 0, reserved: {} });
  }

  private static reservedSum(d: DayState): number {
    return Object.values(d.reserved).reduce((a, b) => a + b.usd, 0);
  }

  private sweep(s: State): boolean {
    const now = this.o.clock.now();
    let dropped = false;
    for (const d of Object.values(s.days)) {
      for (const [id, r] of Object.entries(d.reserved)) {
        if (now - r.at > RESERVATION_TTL_MS) {
          delete d.reserved[id];
          dropped = true;
        }
      }
    }
    return dropped;
  }

  reserve(jobId: string, usd: number): Promise<void> {
    return this.run(async (s, day) => {
      const swept = this.sweep(s);
      const d = this.dayOf(s, day);
      if (jobId in d.reserved) return;
      if (d.usd + FileSpendLedger.reservedSum(d) + usd > this.o.capUsd) {
        if (swept) await this.save(s, day);
        throw new CapacityExhaustedError();
      }
      d.reserved[jobId] = { usd, at: this.o.clock.now() };
      await this.save(s, day);
    });
  }

  commit(jobId: string, actual: { provider: string; usd: number; cr: number; countUsd: boolean }): Promise<void> {
    return this.run(async (s, day) => {
      for (const d of Object.values(s.days)) delete d.reserved[jobId];
      const d = this.dayOf(s, day);
      if (actual.countUsd) d.usd += actual.usd;
      d.cr += actual.cr;
      await this.save(s, day);
    });
  }

  release(jobId: string): Promise<void> {
    return this.run(async (s, day) => {
      let found = false;
      for (const d of Object.values(s.days)) {
        if (jobId in d.reserved) {
          delete d.reserved[jobId];
          found = true;
        }
      }
      if (found) await this.save(s, day);
    });
  }

  remaining(): Promise<{ usd: number; cr: number | null; day: string }> {
    return this.run(async (s, day) => {
      const d = s.days[day] ?? { usd: 0, cr: 0, reserved: {} };
      const { capCr } = this.o;
      return {
        usd: Math.max(0, this.o.capUsd - d.usd - FileSpendLedger.reservedSum(d)),
        cr: capCr == null ? null : Math.max(0, capCr - d.cr),
        day,
      };
    });
  }
}
