import { describe, expect, it } from "vitest";
import type { LogFields, Logger } from "../../../src/core/ports";
import type { CreditLedger } from "../../../src/core/ports/credit-ledger";
import { hasProviderSpend, keepsCreditOnFailure, refundWithRetry } from "../../../src/server/refund-policy";

function logger(): { log: Logger; errors: Array<[string, LogFields | undefined]> } {
  const errors: Array<[string, LogFields | undefined]> = [];
  const log: Logger = {
    info: () => undefined,
    warn: () => undefined,
    error: (m, f) => void errors.push([m, f]),
    child: () => log,
  };
  return { log, errors };
}

function flaky(failures: number): { ledger: CreditLedger; calls: () => number } {
  let calls = 0;
  const ledger: CreditLedger = {
    get: async () => 0,
    debit: async () => 0,
    refund: async () => {
      calls++;
      if (calls <= failures) throw new Error("db down");
      return 1;
    },
  };
  return { ledger, calls: () => calls };
}

const cost = {
  usedFallback: false,
  costUsd: 0,
  attempts: [],
  inputTok: 0,
  outputTok: 0,
  cachedTok: 0,
  thoughtTok: 0,
  costCr: 0,
  ttsSeconds: 0,
};

describe("refundWithRetry", () => {
  it("retries once and succeeds without logging an error", async () => {
    const { ledger, calls } = flaky(1);
    const { log, errors } = logger();
    expect(await refundWithRetry(ledger, "job-1", log, { sleep: async () => undefined })).toBe(true);
    expect(calls()).toBe(2);
    expect(errors).toEqual([]);
  });

  it("logs an error with the job id after the final failure", async () => {
    const { ledger, calls } = flaky(5);
    const { log, errors } = logger();
    expect(await refundWithRetry(ledger, "job-2", log, { sleep: async () => undefined })).toBe(false);
    expect(calls()).toBe(2);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.[0]).toBe("credit.refund_failed");
    expect(errors[0]?.[1]).toMatchObject({ jobId: "job-2", attempts: 2 });
  });
});

describe("keepsCreditOnFailure", () => {
  const failed = (code: string, c?: typeof cost) => ({
    status: "failed" as const,
    error: { stage: "tts" as const, code, message: "x" },
    cost: c ? { ...cost, ...c } : undefined,
  });
  it("keeps the credit only for a cancel after provider spend", () => {
    expect(keepsCreditOnFailure(failed("cancelled", { ...cost, inputTok: 5 }))).toBe(true);
    expect(keepsCreditOnFailure(failed("cancelled", { ...cost, ttsSeconds: 2 }))).toBe(true);
    expect(keepsCreditOnFailure(failed("cancelled", cost))).toBe(false);
    expect(keepsCreditOnFailure(failed("cancelled"))).toBe(false);
    expect(keepsCreditOnFailure(failed("INTERRUPTED", { ...cost, inputTok: 5 }))).toBe(false);
    expect(hasProviderSpend({ ...cost, llmCostUsd: 0.01 })).toBe(true);
  });
});
