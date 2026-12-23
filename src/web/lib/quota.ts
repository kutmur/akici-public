import type { MeResponse } from "../../shared/contracts";

export type Quota = NonNullable<MeResponse["quota"]>;

export function remainingFor(quota: Quota | null | undefined): number | null {
  if (!quota) return null;
  return quota.balance;
}

export function isLow(remaining: number | null): boolean {
  return remaining !== null && remaining <= 2;
}

export function retryMinutes(sec: number | undefined): number | undefined {
  if (sec === undefined) return undefined;
  return Math.max(1, Math.ceil(sec / 60));
}
