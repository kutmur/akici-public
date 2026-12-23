import { and, eq, sql, type SQL } from "drizzle-orm";
import { istanbulDay, nextIstanbulMidnight } from "../../../core/day";
import { InsufficientCreditsError, type CreditLedger, type QuotaKind } from "../../../core/ports/credit-ledger";
import type { Clock } from "../../../core/ports";
import type { QuotaService } from "../../../core/ports/quota";
import type { QuotaConfig } from "../../config";
import type { Db } from "../client";
import { creditBalances, jobs, quotaDebits } from "../schema";

const ANONYMOUS_OWNER = "anonymous";

export const ownerKey = (ownerId: string | null | undefined): string => ownerId ?? ANONYMOUS_OWNER;

export function effectiveBalance(day: string, daily: number): SQL {
  return sql`(case when ${creditBalances.lastTopupDay} < ${day} then greatest(${creditBalances.balance}, ${daily}::int) else ${creditBalances.balance} end)`;
}

class QuotaFull extends Error {}

export class PgQuotaService implements QuotaService {
  constructor(
    private readonly db: Db,
    private readonly config: QuotaConfig,
    private readonly clock: Clock,
  ) {}

  get daily(): number {
    return this.config.daily;
  }

  private today(): string {
    return istanbulDay(new Date(this.clock.now()));
  }

  private async balanceOf(owner: string, day: string, q: Pick<Db, "select"> = this.db): Promise<number> {
    const rows = await q
      .select({ balance: effectiveBalance(day, this.config.daily).mapWith(Number) })
      .from(creditBalances)
      .where(eq(creditBalances.ownerId, owner));
    return rows[0]?.balance ?? this.config.daily;
  }

  async remaining(opts: {
    ownerId?: string | null;
    kind: "system";
  }): Promise<{ balance: number; daily: number; resetsAt: string }> {
    const now = new Date(this.clock.now());
    return {
      balance: await this.balanceOf(ownerKey(opts.ownerId), istanbulDay(now)),
      daily: this.config.daily,
      resetsAt: nextIstanbulMidnight(now).toISOString(),
    };
  }

  async debit(jobId: string, kind: QuotaKind, ownerId: string | null | undefined): Promise<number> {
    const day = this.today();
    const owner = ownerKey(ownerId);
    const daily = this.config.daily;
    if (daily < 1) throw new InsufficientCreditsError();
    try {
      return await this.db.transaction(async (tx) => {
        const fresh = await tx
          .insert(quotaDebits)
          .values({ jobId, ownerId: owner, kind, day })
          .onConflictDoNothing()
          .returning({ jobId: quotaDebits.jobId });
        if (fresh.length === 0) return this.balanceOf(owner, day, tx);
        const eff = effectiveBalance(day, daily);
        const rows = await tx
          .insert(creditBalances)
          .values({ ownerId: owner, balance: daily - 1, lastTopupDay: day })
          .onConflictDoUpdate({
            target: creditBalances.ownerId,
            set: {
              balance: sql`${eff} - 1`,
              lastTopupDay: sql`greatest(${creditBalances.lastTopupDay}, ${day})`,
              updatedAt: sql`now()`,
            },
            setWhere: sql`${eff} >= 1`,
          })
          .returning({ balance: creditBalances.balance });
        if (rows.length === 0) throw new QuotaFull();
        return rows[0]?.balance ?? 0;
      });
    } catch (e) {
      if (e instanceof QuotaFull) throw new InsufficientCreditsError();
      throw e;
    }
  }

  async failedDebitJobIds(): Promise<string[]> {
    const rows = await this.db
      .select({ jobId: quotaDebits.jobId })
      .from(quotaDebits)
      .innerJoin(jobs, sql`${jobs.id}::text = ${quotaDebits.jobId}`)
      .where(and(eq(quotaDebits.day, this.today()), eq(jobs.status, "failed")));
    return rows.map((r) => r.jobId);
  }

  async refund(jobId: string): Promise<boolean> {
    const day = this.today();
    const daily = this.config.daily;
    return this.db.transaction(async (tx) => {
      const gone = await tx.delete(quotaDebits).where(eq(quotaDebits.jobId, jobId)).returning();
      const row = gone[0];
      if (!row) return false;
      const eff = effectiveBalance(day, daily);
      const stale = row.day < day;
      await tx
        .insert(creditBalances)
        .values({ ownerId: row.ownerId, balance: stale ? daily : daily + 1, lastTopupDay: day })
        .onConflictDoUpdate({
          target: creditBalances.ownerId,
          set: {
            balance: sql`(case when ${stale} and ${eff} >= ${daily}::int then ${eff} else ${eff} + 1 end)`,
            lastTopupDay: sql`greatest(${creditBalances.lastTopupDay}, ${day})`,
            updatedAt: sql`now()`,
          },
        });
      return true;
    });
  }
}

export class QuotaCreditLedger implements CreditLedger {
  constructor(private readonly quota: PgQuotaService) {}

  async get(kind: QuotaKind = "system", ownerId?: string | null): Promise<number> {
    const { balance } = await this.quota.remaining({ ownerId: ownerId ?? null, kind });
    return balance;
  }

  debit(jobId: string, kind: QuotaKind = "system", ownerId?: string | null): Promise<number> {
    return this.quota.debit(jobId, kind, ownerId);
  }

  failedDebitJobIds(): Promise<string[]> {
    return this.quota.failedDebitJobIds();
  }

  async refund(jobId: string, kind: QuotaKind = "system", ownerId?: string | null): Promise<number> {
    await this.quota.refund(jobId);
    return this.get(kind, ownerId);
  }
}
