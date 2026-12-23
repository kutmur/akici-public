import { and, eq, gte, lt, sql } from "drizzle-orm";
import { istanbulDay } from "../../../core/day";
import { CapacityExhaustedError } from "../../../core/errors";
import type { Clock, SpendLedger } from "../../../core/ports";
import type { Db } from "../client";
import { spendDaily, spendReservations } from "../schema";

const RESERVATION_TTL_MS = 6 * 60 * 60 * 1000;

const LOCK_PROVIDER = "__lock__";

export interface PgSpendLedgerOptions {
  db: Db;
  capUsd: number;
  capCr?: number;
  clock: Clock;
}

export class PgSpendLedger implements SpendLedger {
  constructor(private readonly o: PgSpendLedgerOptions) {}

  private now(): Date {
    return new Date(this.o.clock.now());
  }

  async reserve(jobId: string, usd: number): Promise<void> {
    const now = this.now();
    const day = istanbulDay(now);
    const expiry = new Date(now.getTime() - RESERVATION_TTL_MS);
    await this.o.db.transaction(async (tx) => {
      await tx
        .insert(spendDaily)
        .values({ day, provider: LOCK_PROVIDER })
        .onConflictDoNothing({ target: [spendDaily.day, spendDaily.provider] });
      await tx
        .select({ day: spendDaily.day })
        .from(spendDaily)
        .where(and(eq(spendDaily.day, day), eq(spendDaily.provider, LOCK_PROVIDER)))
        .for("update");
      await tx.delete(spendReservations).where(lt(spendReservations.at, expiry));
      const existing = await tx
        .select({ jobId: spendReservations.jobId })
        .from(spendReservations)
        .where(eq(spendReservations.jobId, jobId));
      if (existing.length > 0) return;
      const spent = await this.spent(tx, day);
      const reserved = await this.reserved(tx, day, expiry);
      if (spent.usd + reserved + usd > this.o.capUsd) throw new CapacityExhaustedError();
      await tx.insert(spendReservations).values({ jobId, day, usd: String(usd), at: now });
    });
  }

  async commit(jobId: string, actual: { provider: string; usd: number; cr: number; countUsd: boolean }): Promise<void> {
    const day = istanbulDay(this.now());
    const usd = String(actual.countUsd ? actual.usd : 0);
    const cr = String(actual.cr);
    await this.o.db.transaction(async (tx) => {
      await tx.delete(spendReservations).where(eq(spendReservations.jobId, jobId));
      await tx
        .insert(spendDaily)
        .values({ day, provider: actual.provider, usd, cr })
        .onConflictDoUpdate({
          target: [spendDaily.day, spendDaily.provider],
          set: { usd: sql`${spendDaily.usd} + ${usd}::numeric`, cr: sql`${spendDaily.cr} + ${cr}::numeric` },
        });
    });
  }

  async release(jobId: string): Promise<void> {
    await this.o.db.delete(spendReservations).where(eq(spendReservations.jobId, jobId));
  }

  async remaining(): Promise<{ usd: number; cr: number | null; day: string }> {
    const now = this.now();
    const day = istanbulDay(now);
    const expiry = new Date(now.getTime() - RESERVATION_TTL_MS);
    const spent = await this.spent(this.o.db, day);
    const reserved = await this.reserved(this.o.db, day, expiry);
    const capCr = this.o.capCr;
    return {
      usd: Math.max(0, this.o.capUsd - spent.usd - reserved),
      cr: capCr == null ? null : Math.max(0, capCr - spent.cr),
      day,
    };
  }

  private async spent(db: Db, day: string): Promise<{ usd: number; cr: number }> {
    const rows = await db
      .select({
        usd: sql<string>`coalesce(sum(${spendDaily.usd}), 0)::text`,
        cr: sql<string>`coalesce(sum(${spendDaily.cr}), 0)::text`,
      })
      .from(spendDaily)
      .where(eq(spendDaily.day, day));
    return { usd: Number(rows[0]?.usd ?? 0), cr: Number(rows[0]?.cr ?? 0) };
  }

  private async reserved(db: Db, day: string, expiry: Date): Promise<number> {
    const rows = await db
      .select({ usd: sql<string>`coalesce(sum(${spendReservations.usd}), 0)::text` })
      .from(spendReservations)
      .where(and(eq(spendReservations.day, day), gte(spendReservations.at, expiry)));
    return Number(rows[0]?.usd ?? 0);
  }
}
