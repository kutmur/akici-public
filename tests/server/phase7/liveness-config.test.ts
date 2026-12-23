import { describe, expect, it } from "vitest";
import { ConfigError } from "../../../src/core/errors";
import { loadLivenessConfig } from "../../../src/server/recovery";

describe("loadLivenessConfig validation", () => {
  it("accepts the defaults", () => {
    expect(loadLivenessConfig({})).toEqual({
      heartbeatIntervalMs: 10_000,
      recoveryIntervalMs: 60_000,
      staleMs: 45_000,
    });
  });

  it("rejects a stale window shorter than two heartbeats", () => {
    expect(() => loadLivenessConfig({ HEARTBEAT_INTERVAL_MS: "10000", RECOVERY_STALE_MS: "15000" })).toThrow(
      ConfigError,
    );
    expect(loadLivenessConfig({ HEARTBEAT_INTERVAL_MS: "10000", RECOVERY_STALE_MS: "20000" }).staleMs).toBe(20_000);
  });

  it("does not compare against a disabled heartbeat or a disabled stale window", () => {
    expect(
      loadLivenessConfig({ HEARTBEAT_INTERVAL_MS: "0", RECOVERY_STALE_MS: "10", RECOVERY_INTERVAL_MS: "30" }).staleMs,
    ).toBe(10);
    expect(loadLivenessConfig({ HEARTBEAT_INTERVAL_MS: "10000", RECOVERY_STALE_MS: "0" }).staleMs).toBe(0);
  });

  it("rejects a disabled heartbeat with periodic recovery and no explicit stale window", () => {
    expect(() => loadLivenessConfig({ HEARTBEAT_INTERVAL_MS: "0" })).toThrow(ConfigError);
    expect(() => loadLivenessConfig({ HEARTBEAT_INTERVAL_MS: "0", RECOVERY_INTERVAL_MS: "60000" })).toThrow(
      ConfigError,
    );
    expect(loadLivenessConfig({ HEARTBEAT_INTERVAL_MS: "0", RECOVERY_INTERVAL_MS: "0" }).staleMs).toBe(15_000);
    expect(loadLivenessConfig({ HEARTBEAT_INTERVAL_MS: "0", RECOVERY_STALE_MS: "5000" }).staleMs).toBe(5000);
  });
});
