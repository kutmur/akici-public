export interface QuotaService {
  remaining(opts: {
    ownerId?: string | null;
    kind: "system";
  }): Promise<{ balance: number; daily: number; resetsAt: string }>;
}
