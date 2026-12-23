import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { tempDir } from "../support/tmp";
import { ConfigError } from "../../src/core/errors";
import type { Container } from "../../src/server/container";
import { PgliteLockedError } from "../../src/server/db/client";
import { contentSecurityPolicy } from "../../src/server/http/app";
import {
  assertProductionConfig,
  assertProductionWhenHosted,
  buildServerPlan,
  openContainer,
} from "../../src/server/startup";

const scriptSrc = (csp: string): string[] =>
  (csp.split("; ").find((d) => d.startsWith("script-src ")) ?? "").split(" ").slice(1);

describe("buildServerPlan", () => {
  it("sends the production CSP when NODE_ENV is unset", () => {
    const plan = buildServerPlan({ SKIP_DOTENV: "1" });
    expect(plan.production).toBe(false);
    const csp = contentSecurityPolicy(plan.options.csp);
    expect(scriptSrc(csp)).not.toContain("'unsafe-inline'");
    expect(csp).toBe(contentSecurityPolicy({ apiOrigin: undefined, clerkHost: undefined, cdnBaseUrl: undefined }));
  });

  it.each(["development", "test", "production", ""])("never allows inline scripts for NODE_ENV=%s", (nodeEnv) => {
    const env: NodeJS.ProcessEnv = { NODE_ENV: nodeEnv, ALLOW_EPHEMERAL: "1" };
    const csp = contentSecurityPolicy(buildServerPlan(env).options.csp);
    expect(scriptSrc(csp)).not.toContain("'unsafe-inline'");
  });

  it("carries the CORS origins and API origin into the options", () => {
    const plan = buildServerPlan({
      CORS_ALLOWED_ORIGINS: "https://app.example.com",
      API_PUBLIC_ORIGIN: "https://api.example.com",
    });
    expect(plan.options.corsAllowedOrigins).toEqual(["https://app.example.com"]);
    expect(plan.options.csp?.apiOrigin).toBe("https://api.example.com");
  });

  it("offers the legacy voice dir only outside production", () => {
    const tmp = tempDir("plan-voice");
    try {
      mkdirSync(join(tmp.dir, "out", "voice-staging"), { recursive: true });
      vi.spyOn(process, "cwd").mockReturnValue(tmp.dir);
      expect(buildServerPlan({ NODE_ENV: "development" }).options.legacyVoiceDir).toBe(
        join(tmp.dir, "out", "voice-staging"),
      );
      expect(buildServerPlan({ NODE_ENV: "production", ALLOW_EPHEMERAL: "1" }).options.legacyVoiceDir).toBeUndefined();
    } finally {
      vi.restoreAllMocks();
      tmp.cleanup();
    }
  });
});

describe("assertProductionWhenHosted", () => {
  it.each([{ DYNO: "web.1" }, { HEROKU_APP_NAME: "akici" }])("refuses to start outside production on %o", (hosted) => {
    expect(() => assertProductionWhenHosted({ ...hosted })).toThrow(ConfigError);
    expect(() => assertProductionWhenHosted({ ...hosted, NODE_ENV: "development" })).toThrow(ConfigError);
  });

  it("allows production on a host and any mode off a host", () => {
    expect(() => assertProductionWhenHosted({ DYNO: "web.1", NODE_ENV: "production" })).not.toThrow();
    expect(() => assertProductionWhenHosted({})).not.toThrow();
    expect(() => assertProductionWhenHosted({ NODE_ENV: "development", DYNO: " " })).not.toThrow();
  });
});

describe("openContainer", () => {
  const container = {} as Container;
  const busy = () => new PgliteLockedError("/tmp/x", 123);

  it("waits and retries on a busy lock when asked to", async () => {
    const open = vi.fn<() => Promise<Container>>().mockRejectedValueOnce(busy()).mockResolvedValueOnce(container);
    const sleep = vi.fn(async () => {});
    await expect(openContainer(open, true, { sleep })).resolves.toBe(container);
    expect(open).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it("does not wait in production", async () => {
    const open = vi.fn<() => Promise<Container>>().mockRejectedValue(busy());
    const sleep = vi.fn(async () => {});
    await expect(openContainer(open, false, { sleep })).rejects.toBeInstanceOf(PgliteLockedError);
    expect(open).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("gives up after the wait budget", async () => {
    let t = 0;
    const open = vi.fn<() => Promise<Container>>().mockRejectedValue(busy());
    const sleep = vi.fn(async (ms: number) => {
      t += ms;
    });
    await expect(openContainer(open, true, { sleep, now: () => t, waitMs: 1000, retryMs: 250 })).rejects.toBeInstanceOf(
      PgliteLockedError,
    );
    expect(open).toHaveBeenCalledTimes(5);
  });

  it("does not retry other errors, even config errors with a similar message", async () => {
    const open = vi.fn<() => Promise<Container>>().mockRejectedValue(new ConfigError("is in use by pid 5"));
    const sleep = vi.fn(async () => {});
    await expect(openContainer(open, true, { sleep })).rejects.toBeInstanceOf(ConfigError);
    expect(sleep).not.toHaveBeenCalled();
  });
});

describe("assertProductionConfig", () => {
  const SECRET = "zz-SECRET-SENTINEL-value";
  const good: NodeJS.ProcessEnv = {
    NODE_ENV: "production",
    PUBLIC_BASE_URL: "https://app.example.test",
    CLERK_SECRET_KEY: SECRET,
    CLERK_PUBLISHABLE_KEY: "pk_live_x",
    TURNSTILE_SECRET_KEY: SECRET,
    TURNSTILE_SITE_KEY: "site",
    DATABASE_URL: `postgres://u:${SECRET}@h/db`,
    ADMIN_USER_IDS: "user_1",
    TURNSTILE_FAIL_OPEN: "0",
  };
  const hostedGood: NodeJS.ProcessEnv = {
    ...good,
    DYNO: "web.1",
    STORAGE_DRIVER: "r2",
    R2_ACCOUNT_ID: "a",
    R2_ACCESS_KEY_ID: "b",
    R2_SECRET_ACCESS_KEY: SECRET,
    R2_PUBLIC_BUCKET: "p",
    R2_PRIVATE_BUCKET: "q",
    CDN_BASE_URL: "https://cdn.example.test",
    TRUST_PROXY: "1",
    TRUST_PROXY_HOPS: "2",
    CLOUDFLARE_ONLY: "1",
    ORIGIN_SECRET: "0123456789abcdef",
  };
  const message = (env: NodeJS.ProcessEnv): string => {
    try {
      assertProductionConfig(env);
    } catch (e) {
      return e instanceof ConfigError ? e.message : "other";
    }
    return "";
  };
  const without = (env: NodeJS.ProcessEnv, key: string): NodeJS.ProcessEnv => {
    const copy = { ...env };
    delete copy[key];
    return copy;
  };

  it("passes a complete unhosted and hosted configuration", () => {
    expect(message(good)).toBe("");
    expect(message(hostedGood)).toBe("");
  });

  it("requires CLOUDFLARE_ONLY=1 when hosted with two or more proxy hops", () => {
    expect(message(without(hostedGood, "CLOUDFLARE_ONLY"))).toContain(
      "CLOUDFLARE_ONLY (must be 1 when TRUST_PROXY_HOPS",
    );
    expect(message({ ...hostedGood, TRUST_PROXY_HOPS: "3", CLOUDFLARE_ONLY: "" })).toContain("CLOUDFLARE_ONLY");
    expect(message({ ...without(hostedGood, "CLOUDFLARE_ONLY"), TRUST_PROXY_HOPS: "1" })).toBe("");
  });

  it("requires ORIGIN_SECRET when hosted", () => {
    expect(message(without(hostedGood, "ORIGIN_SECRET"))).toContain("ORIGIN_SECRET (must be set when hosted)");
    expect(message({ ...hostedGood, ORIGIN_SECRET: "short" })).toContain("ORIGIN_SECRET");
  });

  it("refuses MODERATION_ENABLED=0 when hosted and allows it only unhosted", () => {
    for (const off of ["0", "false", "off"]) {
      expect(message({ ...hostedGood, MODERATION_ENABLED: off })).toContain(
        "MODERATION_ENABLED (must not be off when hosted)",
      );
    }
    expect(message({ ...hostedGood, MODERATION_ENABLED: "garbage" })).toContain("MODERATION_ENABLED");
    expect(message({ ...hostedGood, MODERATION_ENABLED: "1" })).toBe("");
    expect(message({ ...good, MODERATION_ENABLED: "0" })).toBe("");
  });

  it("validates ORIGIN_SECRET length and OG_IMAGE_URL scheme", () => {
    expect(message({ ...good, ORIGIN_SECRET: "short" })).toContain("ORIGIN_SECRET");
    expect(message({ ...good, ORIGIN_SECRET: "0123456789abcdef" })).toBe("");
    expect(message({ ...good, OG_IMAGE_URL: "http://cdn.example/og.png" })).toContain("OG_IMAGE_URL");
    expect(message({ ...good, OG_IMAGE_URL: "not a url" })).toContain("OG_IMAGE_URL");
    expect(message({ ...good, OG_IMAGE_URL: "https://cdn.example/og.png" })).toBe("");
  });

  it("warns, without failing, when Turnstile fails open", () => {
    const warn = (env: NodeJS.ProcessEnv): string[] => {
      const out: string[] = [];
      assertProductionConfig(env, (m) => out.push(m));
      return out;
    };
    expect(warn(without(good, "TURNSTILE_FAIL_OPEN")).some((m) => m.includes("TURNSTILE_FAIL_OPEN"))).toBe(false);
    expect(warn({ ...good, TURNSTILE_FAIL_OPEN: "true" }).some((m) => m.includes("TURNSTILE_FAIL_OPEN"))).toBe(true);
    expect(warn({ ...good, TURNSTILE_FAIL_OPEN: "0" }).some((m) => m.includes("TURNSTILE_FAIL_OPEN"))).toBe(false);
    for (const [raw, warns] of [
      ["yes", true],
      ["on", true],
      [" 1 ", true],
      ["false", false],
      ["", false],
      ["maybe", false],
    ] as const) {
      expect(warn({ ...good, TURNSTILE_FAIL_OPEN: raw }).some((m) => m.includes("TURNSTILE_FAIL_OPEN"))).toBe(warns);
    }
  });

  it("skips non-production and the e2e mode", () => {
    expect(message({ NODE_ENV: "development" })).toBe("");
    expect(message({ NODE_ENV: "production", FAKE_VENDORS: "1", ALLOW_FAKE_AUTH: "1" })).toBe("");
    const clerkMode = message({ NODE_ENV: "production", FAKE_VENDORS: "1", ALLOW_FAKE_AUTH: "1", AUTH_MODE: "clerk" });
    expect(clerkMode).toContain("CLERK_SECRET_KEY");
    expect(clerkMode).toContain("DATABASE_URL");
    expect(message({ ...hostedGood, AUTH_MODE: "fake" })).toContain("AUTH_MODE=fake");
  });

  it("refuses fake vendors or fake auth when hosted", () => {
    expect(message({ ...hostedGood, FAKE_VENDORS: "1", ALLOW_FAKE_AUTH: "1" })).toContain("FAKE_VENDORS");
    expect(message({ NODE_ENV: "production", DYNO: "web.1", FAKE_VENDORS: "1", ALLOW_FAKE_AUTH: "1" })).toContain(
      "ALLOW_FAKE_AUTH",
    );
  });

  it.each([
    "PUBLIC_BASE_URL",
    "CLERK_SECRET_KEY",
    "CLERK_PUBLISHABLE_KEY",
    "TURNSTILE_SECRET_KEY",
    "TURNSTILE_SITE_KEY",
    "DATABASE_URL",
  ])("lists missing %s", (key) => {
    expect(message(without(good, key))).toContain(key);
  });

  it("refuses a hosted production start with an empty DATABASE_URL", () => {
    expect(message({ ...good, DYNO: "web.1", DATABASE_URL: "" })).toContain("DATABASE_URL");
  });

  it.each([
    "STORAGE_DRIVER",
    "R2_ACCOUNT_ID",
    "R2_ACCESS_KEY_ID",
    "R2_SECRET_ACCESS_KEY",
    "R2_PUBLIC_BUCKET",
    "R2_PRIVATE_BUCKET",
    "CDN_BASE_URL",
    "TRUST_PROXY",
    "TRUST_PROXY_HOPS",
  ])("lists missing %s when hosted", (key) => {
    expect(message(without(hostedGood, key))).toContain(key);
  });

  it("detects hosting through HEROKU_APP_NAME", () => {
    const env = { ...without(hostedGood, "DYNO"), HEROKU_APP_NAME: "app" };
    expect(message(env)).toBe("");
    expect(message(without(env, "TRUST_PROXY"))).toContain("TRUST_PROXY");
  });

  it("derives authorized parties from PUBLIC_BASE_URL only", () => {
    expect(message({ ...good, CLERK_AUTHORIZED_PARTIES: "" })).toBe("");
    expect(message({ ...without(good, "PUBLIC_BASE_URL") })).toContain("CLERK_AUTHORIZED_PARTIES");
  });

  it("rejects insecure URLs, ssl off, ephemeral and turnstile bypass", () => {
    expect(message({ ...good, PUBLIC_BASE_URL: "http://app.example.test" })).toContain("https");
    expect(message({ ...good, PUBLIC_BASE_URL: "http://localhost:3000" })).toBe("");
    expect(message({ ...hostedGood, PUBLIC_BASE_URL: "http://localhost:3000" })).toContain("PUBLIC_BASE_URL");
    expect(message({ ...hostedGood, DATABASE_SSL: "false" })).toContain("DATABASE_SSL");
    expect(message({ ...hostedGood, ALLOW_EPHEMERAL: "1" })).toContain("ALLOW_EPHEMERAL");
    expect(message({ ...good, API_PUBLIC_ORIGIN: "http://api.example.test" })).toContain("API_PUBLIC_ORIGIN");
    expect(message({ ...good, DISABLE_TURNSTILE: "1" })).toContain("DISABLE_TURNSTILE");
  });

  it("lists every problem in one error and never leaks values", () => {
    const m = message({ NODE_ENV: "production", DYNO: "web.1", CLERK_SECRET_KEY: SECRET, DATABASE_SSL: "false" });
    for (const name of ["PUBLIC_BASE_URL", "CLERK_PUBLISHABLE_KEY", "DATABASE_URL", "STORAGE_DRIVER", "TRUST_PROXY"]) {
      expect(m).toContain(name);
    }
    expect(m).not.toContain(SECRET);
    expect(message({ ...good, API_PUBLIC_ORIGIN: `http://${SECRET}.test` })).not.toContain(SECRET);
  });

  it("warns about empty ADMIN_USER_IDS without failing", () => {
    const warn = vi.fn();
    assertProductionConfig(without(good, "ADMIN_USER_IDS"), warn);
    expect(warn).toHaveBeenCalledOnce();
  });
});

describe("buildServerPlan observability", () => {
  const base = { SKIP_DOTENV: "1" };

  it("rejects a non-https OG_IMAGE_URL and passes the origin secret through", () => {
    expect(() => buildServerPlan({ ...base, OG_IMAGE_URL: "http://cdn.example/og.png" })).toThrow(ConfigError);
    expect(() => buildServerPlan({ ...base, OG_IMAGE_URL: "garbage" })).toThrow(ConfigError);
    expect(() => buildServerPlan({ ...base, NODE_ENV: "production", OG_IMAGE_URL: "http://localhost/og.png" })).toThrow(
      ConfigError,
    );
    expect(buildServerPlan({ ...base, OG_IMAGE_URL: "http://localhost:5173/og.png" }).options.ogImageUrl).toBe(
      "http://localhost:5173/og.png",
    );
    expect(buildServerPlan({ ...base, ORIGIN_SECRET: " s3cret-value-0000 " }).options.originSecret).toBe(
      "s3cret-value-0000",
    );
    expect(buildServerPlan(base).options.originSecret).toBeUndefined();
  });

  it("is absent by default", () => {
    const { options } = buildServerPlan(base);
    expect(options.publicConfig).toEqual({ sentry: null, analytics: false });
    expect(options.csp?.sentryOrigin).toBeUndefined();
    expect(options.csp?.simpleAnalytics).toBe(false);
    expect(options.ogImageUrl).toBeUndefined();
    expect(options.cloudflareOnly).toBe(false);
  });

  it("derives the CSP, public config and flags from the environment", () => {
    const { options } = buildServerPlan({
      ...base,
      SENTRY_BROWSER_DSN: "https://pub@o1.ingest.sentry.io/5",
      VITE_SIMPLE_ANALYTICS: "1",
      OG_IMAGE_URL: "https://cdn.example/og.png",
      CLOUDFLARE_ONLY: "1",
    });
    expect(options.csp?.sentryOrigin).toBe("https://o1.ingest.sentry.io");
    expect(options.csp?.simpleAnalytics).toBe(true);
    expect(options.publicConfig?.sentry?.dsn).toBe("https://pub@o1.ingest.sentry.io/5");
    expect(options.ogImageUrl).toBe("https://cdn.example/og.png");
    expect(options.cloudflareOnly).toBe(true);
  });
});
