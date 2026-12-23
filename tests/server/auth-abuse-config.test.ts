import { describe, expect, it } from "vitest";
import { ConfigError } from "../../src/core/errors";
import {
  assertAuthConfigForProduction,
  loadAbuseConfig,
  loadAuthConfig,
  loadModerationConfig,
  resolveTurnstileFailOpen,
} from "../../src/server/config";

describe("loadAuthConfig", () => {
  it("has safe defaults", () => {
    expect(loadAuthConfig({})).toEqual({
      clerkSecretKey: undefined,
      clerkPublishableKey: undefined,
      clerkJwtKey: undefined,
      authorizedParties: [],
      adminUserIds: [],
      termsVersion: "2026-12-v2",
      fake: false,
    });
  });
  it("parses lists, flags and the fallback publishable key", () => {
    const c = loadAuthConfig({
      VITE_CLERK_PUBLISHABLE_KEY: "pk_x",
      CLERK_AUTHORIZED_PARTIES: " https://a.test , ,https://b.test",
      ADMIN_USER_IDS: "u1,u2",
      TERMS_VERSION: "v9",
      FAKE_VENDORS: "1",
    });
    expect(c.clerkPublishableKey).toBe("pk_x");
    expect(c.authorizedParties).toEqual(["https://a.test", "https://b.test"]);
    expect(c.adminUserIds).toEqual(["u1", "u2"]);
    expect(c.termsVersion).toBe("v9");
    expect(c.fake).toBe(true);
  });
  it("AUTH_MODE decides fake auth; unset follows FAKE_VENDORS", () => {
    expect(loadAuthConfig({ FAKE_VENDORS: "1" }).fake).toBe(true);
    expect(loadAuthConfig({ FAKE_VENDORS: "1", AUTH_MODE: "clerk" }).fake).toBe(false);
    expect(loadAuthConfig({ FAKE_VENDORS: "1", AUTH_MODE: "fake" }).fake).toBe(true);
    expect(loadAuthConfig({ AUTH_MODE: "fake" }).fake).toBe(true);
    expect(loadAuthConfig({ AUTH_MODE: "clerk" }).fake).toBe(false);
    expect(loadAuthConfig({ FAKE_VENDORS: "1", AUTH_MODE: " " }).fake).toBe(true);
    expect(() => loadAuthConfig({ AUTH_MODE: "banana" })).toThrow(/AUTH_MODE/);
  });
  it("AUTH_MODE=clerk with fake vendors still demands Clerk and Turnstile keys in production", () => {
    const env = { FAKE_VENDORS: "1", AUTH_MODE: "clerk" };
    expect(() => assertAuthConfigForProduction(loadAuthConfig(env), "production", loadAbuseConfig(env))).toThrow(
      /CLERK_SECRET_KEY/,
    );
    const full = {
      ...env,
      CLERK_SECRET_KEY: "sk_test_x",
      CLERK_PUBLISHABLE_KEY: "pk_test_x",
      CLERK_AUTHORIZED_PARTIES: "http://localhost:5180",
      TURNSTILE_SECRET_KEY: "s",
      TURNSTILE_SITE_KEY: "k",
    };
    expect(() =>
      assertAuthConfigForProduction(loadAuthConfig(full), "production", loadAbuseConfig(full)),
    ).not.toThrow();
  });
  it("ignores a leftover BETA_INVITE_ONLY of any value", () => {
    for (const v of ["1", "0", "maybe"]) {
      expect(() => loadAuthConfig({ BETA_INVITE_ONLY: v })).not.toThrow();
      expect(loadAuthConfig({ BETA_INVITE_ONLY: v })).toEqual(loadAuthConfig({}));
    }
  });
  it("prefers CLERK_PUBLISHABLE_KEY over the fallback", () => {
    expect(loadAuthConfig({ CLERK_PUBLISHABLE_KEY: "a", VITE_CLERK_PUBLISHABLE_KEY: "b" }).clerkPublishableKey).toBe(
      "a",
    );
  });
  it("names variables, never values, on invalid input", () => {
    try {
      loadAuthConfig({ AUTH_MODE: "maybe-secret-value" });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      expect((e as Error).message).toContain("AUTH_MODE");
      expect((e as Error).message).not.toContain("maybe-secret-value");
    }
  });
});

describe("env whitespace and fallback names", () => {
  it("falls back to NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY after VITE_CLERK_PUBLISHABLE_KEY", () => {
    expect(loadAuthConfig({ NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "n" }).clerkPublishableKey).toBe("n");
    expect(
      loadAuthConfig({ VITE_CLERK_PUBLISHABLE_KEY: "v", NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "n" }).clerkPublishableKey,
    ).toBe("v");
  });
  it("trims pasted keys and treats whitespace-only values as unset", () => {
    const auth = loadAuthConfig({
      CLERK_SECRET_KEY: "  sk_x \n",
      CLERK_PUBLISHABLE_KEY: "   ",
      NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: " pk_n ",
    });
    expect(auth.clerkSecretKey).toBe("sk_x");
    expect(auth.clerkPublishableKey).toBe("pk_n");
    const abuse = loadAbuseConfig({ TURNSTILE_SECRET_KEY: " sec ", TURNSTILE_SITE_KEY: " site\t" });
    expect(abuse.turnstileSecretKey).toBe("sec");
    expect(abuse.turnstileSiteKey).toBe("site");
  });
});

describe("assertAuthConfigForProduction", () => {
  it("requires Clerk keys in production", () => {
    expect(() => assertAuthConfigForProduction(loadAuthConfig({}), "production", loadAbuseConfig({}))).toThrow(
      /CLERK_SECRET_KEY.*CLERK_PUBLISHABLE_KEY/,
    );
    expect(() =>
      assertAuthConfigForProduction(
        loadAuthConfig({
          CLERK_SECRET_KEY: "sk",
          CLERK_PUBLISHABLE_KEY: "pk",
          CLERK_AUTHORIZED_PARTIES: "https://a.test",
        }),
        "production",
        loadAbuseConfig({ TURNSTILE_SECRET_KEY: "ts", TURNSTILE_SITE_KEY: "tk" }),
      ),
    ).not.toThrow();
  });
  it("requires authorized parties in production, defaulting to the PUBLIC_BASE_URL origin", () => {
    const keys = { CLERK_SECRET_KEY: "sk", CLERK_PUBLISHABLE_KEY: "pk", NODE_ENV: "production" };
    const abuse = loadAbuseConfig({ TURNSTILE_SECRET_KEY: "ts", TURNSTILE_SITE_KEY: "tk" });
    const bare = loadAuthConfig(keys);
    expect(bare.authorizedParties).toEqual([]);
    expect(() => assertAuthConfigForProduction(bare, "production", abuse)).toThrow(
      /CLERK_AUTHORIZED_PARTIES.*PUBLIC_BASE_URL/,
    );
    const defaulted = loadAuthConfig({ ...keys, PUBLIC_BASE_URL: "https://app.example.com/some/path/" });
    expect(defaulted.authorizedParties).toEqual(["https://app.example.com"]);
    expect(() => assertAuthConfigForProduction(defaulted, "production", abuse)).not.toThrow();
    const explicit = loadAuthConfig({
      ...keys,
      PUBLIC_BASE_URL: "https://app.example.com",
      CLERK_AUTHORIZED_PARTIES: "https://other.test",
    });
    expect(explicit.authorizedParties).toEqual(["https://other.test"]);
  });
  it("does not default authorized parties outside production or in fake mode", () => {
    expect(loadAuthConfig({ PUBLIC_BASE_URL: "https://app.example.com" }).authorizedParties).toEqual([]);
    expect(
      loadAuthConfig({ NODE_ENV: "production", FAKE_VENDORS: "1", PUBLIC_BASE_URL: "https://app.example.com" })
        .authorizedParties,
    ).toEqual([]);
  });
  it("does not apply outside production or in fake mode", () => {
    expect(() => assertAuthConfigForProduction(loadAuthConfig({}), "development", loadAbuseConfig({}))).not.toThrow();
    expect(() =>
      assertAuthConfigForProduction(loadAuthConfig({ FAKE_VENDORS: "1" }), "production", loadAbuseConfig({})),
    ).not.toThrow();
  });
});

describe("loadAbuseConfig", () => {
  it("reads GALLERY_PER_IP_PER_MINUTE and rejects junk", () => {
    expect(loadAbuseConfig({ GALLERY_PER_IP_PER_MINUTE: "30" }).galleryPerIpPerMinute).toBe(30);
    expect(() => loadAbuseConfig({ GALLERY_PER_IP_PER_MINUTE: "0" })).toThrow(/GALLERY_PER_IP_PER_MINUTE/);
  });

  it("reads FEEDBACK_PER_USER_PER_HOUR and rejects junk", () => {
    expect(loadAbuseConfig({ FEEDBACK_PER_USER_PER_HOUR: "5" }).feedbackPerUserPerHour).toBe(5);
    expect(() => loadAbuseConfig({ FEEDBACK_PER_USER_PER_HOUR: "0" })).toThrow(/FEEDBACK_PER_USER_PER_HOUR/);
  });

  it("reads RATE_LIMIT_JOBS_PER_USER_PER_HOUR and rejects junk", () => {
    expect(loadAbuseConfig({ RATE_LIMIT_JOBS_PER_USER_PER_HOUR: "3" }).rateLimitJobsPerUserPerHour).toBe(3);
    expect(() => loadAbuseConfig({ RATE_LIMIT_JOBS_PER_USER_PER_HOUR: "0" })).toThrow(
      /RATE_LIMIT_JOBS_PER_USER_PER_HOUR/,
    );
  });

  it("fails Turnstile closed by default in production and open elsewhere", () => {
    expect(loadAbuseConfig({ NODE_ENV: "production" }).turnstileFailOpen).toBe(false);
    expect(loadAbuseConfig({ NODE_ENV: "production", TURNSTILE_FAIL_OPEN: "1" }).turnstileFailOpen).toBe(true);
    expect(loadAbuseConfig({ NODE_ENV: "development" }).turnstileFailOpen).toBe(true);
    expect(loadAbuseConfig({ TURNSTILE_FAIL_OPEN: "0" }).turnstileFailOpen).toBe(false);
  });

  it("parses odd TURNSTILE_FAIL_OPEN values the same way for config and startup", () => {
    const cases: Array<[string, boolean]> = [
      ["yes", true],
      ["on", true],
      [" 1 ", true],
      ["TRUE", true],
      ["0", false],
      ["false", false],
      ["no", false],
      ["", false],
      ["   ", false],
    ];
    for (const [raw, open] of cases) {
      const env = { NODE_ENV: "production", TURNSTILE_FAIL_OPEN: raw };
      expect(loadAbuseConfig(env).turnstileFailOpen).toBe(raw.trim() === "" ? false : open);
      expect(resolveTurnstileFailOpen(env)).toBe(loadAbuseConfig(env).turnstileFailOpen);
    }
    expect(() => loadAbuseConfig({ TURNSTILE_FAIL_OPEN: "maybe" })).toThrow(/TURNSTILE_FAIL_OPEN/);
  });

  it("has defaults", () => {
    expect(loadAbuseConfig({})).toEqual({
      rateLimitPerIpPerMin: 10,
      rateLimitJobsPerIpPerHour: 20,
      rateLimitJobsPerUserPerHour: 10,
      reportPerUserPerHour: 10,
      feedbackPerUserPerHour: 30,
      cacheVoicePerUserPerHour: 10,
      galleryPerIpPerMinute: 120,
      turnstileSecretKey: undefined,
      turnstileSiteKey: undefined,
      turnstileFailOpen: true,
      turnstileDisabled: false,
    });
  });
  it("reads overrides and the site key fallback", () => {
    const c = loadAbuseConfig({
      RATE_LIMIT_PER_IP_PER_MIN: "5",
      RATE_LIMIT_JOBS_PER_IP_PER_HOUR: "7",
      TURNSTILE_SECRET_KEY: "s",
      VITE_TURNSTILE_SITE_KEY: "site",
      TURNSTILE_FAIL_OPEN: "0",
    });
    expect(c).toMatchObject({
      rateLimitPerIpPerMin: 5,
      rateLimitJobsPerIpPerHour: 7,
      turnstileSecretKey: "s",
      turnstileSiteKey: "site",
      turnstileFailOpen: false,
    });
  });
  it("allows DISABLE_TURNSTILE=1 in development only", () => {
    expect(loadAbuseConfig({ DISABLE_TURNSTILE: "1" }).turnstileDisabled).toBe(true);
    for (const env of [
      { DISABLE_TURNSTILE: "1", NODE_ENV: "production" },
      { DISABLE_TURNSTILE: "1", DYNO: "web.1" },
      { DISABLE_TURNSTILE: "1", CLERK_SECRET_KEY: "sk_live_abc123" },
    ]) {
      expect(() => loadAbuseConfig(env)).toThrow(ConfigError);
      expect(() => loadAbuseConfig(env)).toThrow(/DISABLE_TURNSTILE/);
    }
  });
  it("rejects bad numbers by name", () => {
    expect(() => loadAbuseConfig({ RATE_LIMIT_PER_IP_PER_MIN: "0" })).toThrow(/RATE_LIMIT_PER_IP_PER_MIN/);
  });
});

describe("loadModerationConfig", () => {
  it("has defaults", () => {
    expect(loadModerationConfig({})).toEqual({
      model: "qwen3-guard-4b",
      timeoutMs: 15000,
      enabled: true,
      failClosed: false,
    });
  });
  it("reads overrides", () => {
    expect(
      loadModerationConfig({ EVREN_MODERATION_MODEL: "m", MODERATION_TIMEOUT_MS: "100", MODERATION_ENABLED: "off" }),
    ).toEqual({ model: "m", timeoutMs: 100, enabled: false, failClosed: false });
    expect(loadModerationConfig({ MODERATION_FAIL_CLOSED: "1" }).failClosed).toBe(true);
  });
  it("fails closed by default in production or when hosted, with an explicit override", () => {
    expect(loadModerationConfig({ NODE_ENV: "production" }).failClosed).toBe(true);
    expect(loadModerationConfig({ DYNO: "web.1" }).failClosed).toBe(true);
    expect(loadModerationConfig({ HEROKU_APP_NAME: "akici" }).failClosed).toBe(true);
    expect(loadModerationConfig({ NODE_ENV: "development" }).failClosed).toBe(false);
    expect(loadModerationConfig({ NODE_ENV: "production", MODERATION_FAIL_CLOSED: "0" }).failClosed).toBe(false);
  });
});
