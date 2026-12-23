import { AppError } from "../errors";

export type QuotaKind = "system";

export interface CreditLedger {
  get(kind?: QuotaKind, ownerId?: string | null): Promise<number>;

  debit(jobId: string, kind?: QuotaKind, ownerId?: string | null): Promise<number>;

  refund(jobId: string, kind?: QuotaKind, ownerId?: string | null): Promise<number>;

  failedDebitJobIds?(): Promise<string[]>;
}

export class InsufficientCreditsError extends AppError {
  constructor() {
    super("Not enough credits.", "INSUFFICIENT_CREDITS", false);
  }
}
