import { eq, sql } from "drizzle-orm";
import type { AuditEntryInput } from "../../../core/ports/audit";
import type { AuthUser } from "../../../core/ports/auth";
import type { UserRecord, UserRole, UserStore } from "../../../core/ports/users";
import type { Db } from "../client";
import { auditLog, users } from "../schema";
import { auditRow } from "./audit-log";

type UserRow = typeof users.$inferSelect;

function toRecord(r: UserRow): UserRecord {
  return {
    id: r.id,
    email: r.email,
    role: r.role === "admin" ? "admin" : "user",
    bannedAt: r.bannedAt ? r.bannedAt.toISOString() : null,
    acceptedTermsVersion: r.acceptedTermsVersion,
    acceptedTermsAt: r.acceptedTermsAt ? r.acceptedTermsAt.toISOString() : null,
    createdAt: r.createdAt.toISOString(),
  };
}

export class PgUserStore implements UserStore {
  constructor(private readonly db: Db) {}

  async upsertFromAuth(u: AuthUser): Promise<UserRecord> {
    const merged = sql`coalesce(excluded.email, ${users.email})`;
    const rows = await this.db
      .insert(users)
      .values({ id: u.id, email: u.email })
      .onConflictDoUpdate({
        target: users.id,
        set: { email: merged },
        setWhere: sql`${users.email} is distinct from ${merged}`,
      })
      .returning();
    const row = rows[0] ?? (await this.db.select().from(users).where(eq(users.id, u.id)).limit(1))[0];
    if (!row) throw new Error("User upsert returned no row");
    return toRecord(row);
  }

  async get(id: string): Promise<UserRecord | null> {
    const rows = await this.db.select().from(users).where(eq(users.id, id)).limit(1);
    return rows[0] ? toRecord(rows[0]) : null;
  }

  async acceptTerms(userId: string, version: string): Promise<void> {
    await this.db
      .update(users)
      .set({ acceptedTermsVersion: version, acceptedTermsAt: new Date() })
      .where(eq(users.id, userId));
  }

  async setBanned(userId: string, banned: boolean): Promise<void> {
    await this.db
      .update(users)
      .set({ bannedAt: banned ? new Date() : null })
      .where(eq(users.id, userId));
  }

  async setBannedAudited(userId: string, banned: boolean, entry: AuditEntryInput): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx
        .update(users)
        .set({ bannedAt: banned ? new Date() : null })
        .where(eq(users.id, userId));
      await tx.insert(auditLog).values(auditRow(entry));
    });
  }

  async setRole(userId: string, role: UserRole): Promise<void> {
    await this.db.update(users).set({ role }).where(eq(users.id, userId));
  }
}
