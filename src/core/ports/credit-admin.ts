export interface AdminUserRow {
  id: string;
  email: string | null;
  createdAt: string;
  bannedAt: string | null;
  balance: number;
}

export interface CreditAdmin {
  searchUsers(
    q: string,
    opts: { limit: number; cursor?: string },
  ): Promise<{ items: AdminUserRow[]; nextCursor: string | null }>;

  grant(userId: string, add: number, actorId: string): Promise<{ before: number; after: number } | null>;
}

export const MAX_CREDIT_BALANCE = 100000;

export class InvalidCursorError extends Error {
  constructor() {
    super("Invalid cursor.");
    this.name = "InvalidCursorError";
  }
}

export class CreditOverflowError extends Error {
  constructor() {
    super(`Balance cannot exceed ${MAX_CREDIT_BALANCE}.`);
    this.name = "CreditOverflowError";
  }
}
