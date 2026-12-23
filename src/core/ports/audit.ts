export interface AuditEntryInput {
  actorId: string;
  action: string;
  targetType: string;
  targetId: string;
  meta?: Record<string, unknown>;
}

export interface AuditEntry {
  id: number;
  at: string;
  actorId: string;
  action: string;
  targetType: string;
  targetId: string;
  meta: Record<string, unknown>;
}

export interface AuditLog {
  record(entry: AuditEntryInput): Promise<void>;

  list(opts: { limit: number; cursor?: string }): Promise<{ items: AuditEntry[]; nextCursor: string | null }>;
}
