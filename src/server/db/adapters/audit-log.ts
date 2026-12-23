import { desc, lt } from "drizzle-orm";
import type { AuditEntry, AuditEntryInput, AuditLog } from "../../../core/ports/audit";
import type { Db } from "../client";
import { auditLog } from "../schema";

const MAX_PAGE = 100;
const MAX_TARGET = 200;
const MAX_ID = 2_147_483_647;

function decodeCursor(cursor: string | undefined): number | undefined {
  if (!cursor || !/^\d{1,10}$/.test(cursor)) return undefined;
  const n = Number(cursor);
  return n >= 1 && n <= MAX_ID ? n : undefined;
}

export function auditRow(entry: AuditEntryInput): typeof auditLog.$inferInsert {
  return {
    actorId: entry.actorId.slice(0, MAX_TARGET),
    action: entry.action,
    targetType: entry.targetType,
    targetId: entry.targetId.slice(0, MAX_TARGET),
    meta: entry.meta ?? {},
  };
}

function metaOf(v: unknown): Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

export class PgAuditLog implements AuditLog {
  constructor(private readonly db: Db) {}

  async record(entry: AuditEntryInput): Promise<void> {
    await this.db.insert(auditLog).values(auditRow(entry));
  }

  async list(opts: { limit: number; cursor?: string }): Promise<{ items: AuditEntry[]; nextCursor: string | null }> {
    const n = Number.isFinite(opts.limit) ? Math.min(MAX_PAGE, Math.max(1, Math.trunc(opts.limit))) : 1;
    const before = decodeCursor(opts.cursor);
    const rows = await this.db
      .select()
      .from(auditLog)
      .where(before === undefined ? undefined : lt(auditLog.id, before))
      .orderBy(desc(auditLog.id))
      .limit(n + 1);
    const page = rows.slice(0, n);
    const last = page[page.length - 1];
    return {
      items: page.map((r): AuditEntry => ({
        id: r.id,
        at: r.at.toISOString(),
        actorId: r.actorId,
        action: r.action,
        targetType: r.targetType,
        targetId: r.targetId,
        meta: metaOf(r.meta),
      })),
      nextCursor: rows.length > n && last ? String(last.id) : null,
    };
  }
}
