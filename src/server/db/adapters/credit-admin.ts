import { and, desc, eq, or, sql } from "drizzle-orm";
import { istanbulDay } from "../../../core/day";
import type { Clock } from "../../../core/ports";
import {
  CreditOverflowError,
  InvalidCursorError,
  MAX_CREDIT_BALANCE,
  type AdminUserRow,
  type CreditAdmin,
} from "../../../core/ports/credit-admin";
import type { QuotaConfig } from "../../config";
import type { Db } from "../client";
import { auditLog, creditBalances, users } from "../schema";
import { auditRow } from "./audit-log";
import { effectiveBalance } from "./quota";

const MAX_PAGE = 50;

function likeEscape(s: string): string {
  return s.replace(/[\\%_]/g, (m) => `\\${m}`);
}

const createdMs = sql`floor(extract(epoch from ${users.createdAt}) * 1000)::bigint`;

function decodeCursor(cursor: string | undefined): { ms: string; id: string } | undefined {
  if (!cursor) return undefined;
  const i = cursor.indexOf("|");
  if (i < 1) throw new InvalidCursorError();
  const ms = cursor.slice(0, i);
  const id = cursor.slice(i + 1);
  if (!/^\d{1,16}$/.test(ms) || id === "" || id.length > 200) throw new InvalidCursorError();
  return { ms, id };
}

export class PgCreditAdmin implements CreditAdmin {
  constructor(
    private readonly db: Db,
    private readonly config: QuotaConfig,
    private readonly clock: Clock,
  ) {}

  private today(): string {
    return istanbulDay(new Date(this.clock.now()));
  }

  async searchUsers(
    q: string,
    opts: { limit: number; cursor?: string },
  ): Promise<{ items: AdminUserRow[]; nextCursor: string | null }> {
    const n = Math.min(MAX_PAGE, Math.max(1, Math.trunc(opts.limit)));
    const term = q.trim();
    const cur = decodeCursor(opts.cursor);
    const filters = [
      term === ""
        ? undefined
        : or(eq(users.id, term), sql`lower(${users.email}) like ${`%${likeEscape(term.toLowerCase())}%`} escape '\\'`),
      cur
        ? or(
            sql`${createdMs} < ${cur.ms}::bigint`,
            and(sql`${createdMs} = ${cur.ms}::bigint`, sql`${users.id} < ${cur.id}`),
          )
        : undefined,
    ];
    const rows = await this.db
      .select({
        id: users.id,
        email: users.email,
        createdAt: users.createdAt,
        createdMs: createdMs.mapWith(String),
        bannedAt: users.bannedAt,
        balance:
          sql<number>`coalesce(${effectiveBalance(this.today(), this.config.daily)}, ${this.config.daily}::int)`.mapWith(
            Number,
          ),
      })
      .from(users)
      .leftJoin(creditBalances, eq(creditBalances.ownerId, users.id))
      .where(and(...filters))
      .orderBy(sql`${createdMs} desc`, desc(users.id))
      .limit(n + 1);
    const page = rows.slice(0, n);
    const last = page[page.length - 1];
    return {
      items: page.map((r) => ({
        id: r.id,
        email: r.email,
        createdAt: r.createdAt.toISOString(),
        bannedAt: r.bannedAt ? r.bannedAt.toISOString() : null,
        balance: r.balance,
      })),
      nextCursor: rows.length > n && last ? `${last.createdMs}|${last.id}` : null,
    };
  }

  async grant(userId: string, add: number, actorId: string): Promise<{ before: number; after: number } | null> {
    const day = this.today();
    const daily = this.config.daily;
    if (daily + add > MAX_CREDIT_BALANCE) throw new CreditOverflowError();
    return this.db.transaction(async (tx) => {
      const known = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).limit(1);
      if (known.length === 0) return null;
      const rows = await tx
        .insert(creditBalances)
        .values({ ownerId: userId, balance: daily + add, lastTopupDay: day })
        .onConflictDoUpdate({
          target: creditBalances.ownerId,
          set: {
            balance: sql`${effectiveBalance(day, daily)} + ${add}`,
            lastTopupDay: sql`greatest(${creditBalances.lastTopupDay}, ${day})`,
            updatedAt: sql`now()`,
          },
          setWhere: sql`${effectiveBalance(day, daily)} + ${add} <= ${MAX_CREDIT_BALANCE}`,
        })
        .returning({ balance: creditBalances.balance });
      if (rows.length === 0) throw new CreditOverflowError();
      const after = rows[0]?.balance ?? daily + add;
      const before = after - add;
      await tx.insert(auditLog).values(
        auditRow({
          actorId,
          action: "credits.grant",
          targetType: "user",
          targetId: userId,
          meta: { add, before, after },
        }),
      );
      return { before, after };
    });
  }
}
