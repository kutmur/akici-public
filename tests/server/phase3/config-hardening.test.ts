import { describe, expect, it } from "vitest";
import { ConfigError } from "../../../src/core/errors";
import { loadDbConfig, loadRecoveryStaleMs } from "../../../src/server/config";
import { redact } from "../../../src/server/redact";

describe("loadRecoveryStaleMs", () => {
  it("defaults to 45 seconds when unset or blank", () => {
    expect(loadRecoveryStaleMs({})).toBe(45_000);
    expect(loadRecoveryStaleMs({ RECOVERY_STALE_MS: "" })).toBe(45_000);
  });

  it("reads a number, including 0 (everything counts as stale)", () => {
    expect(loadRecoveryStaleMs({ RECOVERY_STALE_MS: "0" })).toBe(0);
    expect(loadRecoveryStaleMs({ RECOVERY_STALE_MS: "1500" })).toBe(1500);
  });

  it("rejects negatives and non-numbers, naming only the variable", () => {
    for (const bad of ["-1", "abc", "NaN"]) {
      let err: unknown;
      try {
        loadRecoveryStaleMs({ RECOVERY_STALE_MS: bad });
      } catch (e) {
        err = e;
      }
      expect(err, bad).toBeInstanceOf(ConfigError);
      const message = (err as ConfigError).message;
      expect(message).toContain("RECOVERY_STALE_MS");
      expect(message).not.toContain(`: ${bad}`);
    }
  });
});

describe("loadDbConfig secrets", () => {
  const PASSWORD = "zz-pg-PASSWORD-sentinel-4821";

  it("registers the URL password so redact() masks it everywhere", () => {
    const url = `postgres://appuser:${PASSWORD}@db.example.com:5432/app`;
    expect(redact(`could not connect with ${PASSWORD}`)).toContain(PASSWORD);
    const cfg = loadDbConfig({ DATABASE_URL: url });
    expect(cfg.databaseUrl).toBe(url);
    expect(redact(`could not connect with ${PASSWORD}`)).not.toContain(PASSWORD);
    expect(redact(`password for ${encodeURIComponent(PASSWORD)} failed`)).not.toContain(PASSWORD);
  });

  it("registers a percent-encoded password in its decoded form", () => {
    const raw = "p@ss/w0rd:zz-sentinel-9913";
    const url = `postgresql://u:${encodeURIComponent(raw)}@h.example.com/db`;
    loadDbConfig({ DATABASE_URL: url });
    expect(redact(`auth failed for ${raw}`)).not.toContain(raw);
  });

  it("registers nothing for a URL without a password and tolerates an unparsable one", () => {
    expect(() => loadDbConfig({ DATABASE_URL: "postgres://u@h.example.com/db" })).not.toThrow();
    expect(() => loadDbConfig({ DATABASE_URL: "postgres://[bad" })).not.toThrow();
    expect(redact("nothing to hide here")).toBe("nothing to hide here");
  });

  it("rejects a non-postgres URL without echoing it", () => {
    const secretUrl = "mysql://u:zz-mysql-secret-7731@h/db";
    let err: unknown;
    try {
      loadDbConfig({ DATABASE_URL: secretUrl });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ConfigError);
    expect((err as ConfigError).message).toContain("DATABASE_URL");
    expect((err as ConfigError).message).not.toContain("zz-mysql-secret-7731");
  });

  it("derives ssl from the host in auto mode and honours explicit modes", () => {
    expect(loadDbConfig({ DATABASE_URL: "postgres://u:p@localhost/db" }).ssl).toBe(false);
    expect(loadDbConfig({ DATABASE_URL: "postgres://u:p@db.example.com/db" }).ssl).toBe(true);
    expect(loadDbConfig({ DATABASE_URL: "postgres://u:p@db.example.com/db", DATABASE_SSL: "false" }).ssl).toBe(false);
    expect(loadDbConfig({ DATABASE_URL: "postgres://u:p@localhost/db", DATABASE_SSL: "true" }).ssl).toBe(true);
    expect(loadDbConfig({}).ssl).toBe(false);
  });
});
