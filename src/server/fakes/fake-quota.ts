import type { Clock } from "../../core/ports";
import { EVREN_DAILY_TOKEN_CAP, type EvrenQuotaReader } from "../adapters/evren/quota";

export function createFakeQuotaReader(clock: Clock): EvrenQuotaReader {
  return {
    configured: true,
    read: async () => ({
      fetchedAt: new Date(clock.now()).toISOString(),
      level: "ok",
      windowCapTokens: 2_500_000,
      windowUsedTokens: 0,
      windowMinutes: 5,
      dailyLimitTokens: EVREN_DAILY_TOKEN_CAP,
      dailyUsedTokens: 0,
      dailyRemainingTokens: EVREN_DAILY_TOKEN_CAP,
      concurrentRequests: 0,
      concurrencyLimit: 8,
    }),
  };
}
