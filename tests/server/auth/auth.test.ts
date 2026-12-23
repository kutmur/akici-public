import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { AuthUnavailableError, BannedError, ConfigError, TermsRequiredError } from "../../../src/core/errors";
import type { Logger, LogFields } from "../../../src/core/ports";
import type { AuthUser } from "../../../src/core/ports/auth";
import type { UserRecord, UserStore } from "../../../src/core/ports/users";
import { UNVERIFIED_CACHE_TTL_MS, VERIFIED_CACHE_TTL_MS, type ClerkUserFacts } from "../../../src/server/auth/clerk";
import {
  assertCanGenerate,
  createClerkAuthenticator,
  createFakeAuthenticator,
  optionalAuth,
  requireAdmin,
  requireUser,
  selectAuthenticator,
  toHttpError,
} from "../../../src/server/auth";
import type { AuthConfig } from "../../../src/server/config";
import type { AppEnv } from "../../../src/server/http/env";
import { errorResponse, HttpError } from "../../../src/server/http/util";

function memLogger() {
  const lines: string[] = [];
  const log = (level: string) => (msg: string, f?: LogFields) => {
    lines.push(`${level} ${msg} ${JSON.stringify(f ?? {})}`);
  };
  const logger: Logger = { info: log("info"), warn: log("warn"), error: log("error"), child: () => logger };
  return { logger, lines };
}

type Verify = NonNullable<Parameters<typeof createClerkAuthenticator>[0]["verify"]>;

const ok = (claims: Record<string, unknown>) => ({ data: claims });
const fail = (reason?: string) => ({ errors: [reason === undefined ? {} : { reason }] });

function clerkWith(verify: Verify, logger: Logger, lookupUser?: (id: string) => Promise<ClerkUserFacts>) {
  return createClerkAuthenticator({
    secretKey: "sk_test_x",
    authorizedParties: ["http://x"],
    logger,
    verify,
    lookupUser:
      lookupUser ??
      (async () => {
        throw new Error("lookup not expected");
      }),
  });
}

describe("clerk authenticator", () => {
  it("prefers Bearer over the cookie and maps claims", async () => {
    const { logger } = memLogger();
    const verify = vi.fn<Verify>(async () => ok({ sub: "user_1", email: "a@b.c" }));
    const a = clerkWith(verify, logger);
    const u = await a.verify({ authorization: "Bearer tok-header", cookie: "__session=tok-cookie", method: "POST" });
    expect(u).toEqual({ id: "user_1", email: "a@b.c", emailVerified: null });
    expect(verify.mock.calls[0]?.[0]).toBe("tok-header");
    expect(verify.mock.calls[0]?.[1]).toMatchObject({ secretKey: "sk_test_x", authorizedParties: ["http://x"] });
  });

  it("falls back to the cookie, tolerating garbage cookie headers", async () => {
    const { logger } = memLogger();
    const verify = vi.fn<Verify>(async () => ok({ sub: "u2", primary_email_address: "p@q.r" }));
    const a = clerkWith(verify, logger);
    expect(await a.verify({ cookie: "junk; =x; a=b=c; __session=tok%ZZ; ;", method: "GET" })).toEqual({
      id: "u2",
      email: "p@q.r",
      emailVerified: null,
    });
    expect(verify.mock.calls[0]?.[0]).toBe("tok%ZZ");
    expect(await a.verify({ cookie: "novalue; ;;=", method: "GET" })).toBeNull();
    expect(await a.verify({ authorization: "Basic abc" })).toBeNull();
    expect(await a.verify({})).toBeNull();
  });

  it("email is null when claims lack it", async () => {
    const { logger } = memLogger();
    const a = clerkWith(async () => ok({ sub: "u3" }), logger);
    expect(await a.verify({ authorization: "Bearer t", method: "GET" })).toEqual({
      id: "u3",
      email: null,
      emailVerified: null,
    });
  });

  it("an { errors } result with a token reason is anonymous", async () => {
    const { logger, lines } = memLogger();
    for (const reason of ["token-expired", "token-invalid-signature", "token-invalid-authorized-parties"]) {
      const a = clerkWith(async () => fail(reason), logger);
      expect(await a.verify({ authorization: "Bearer tok-SECRET-1" })).toBeNull();
    }
    expect(lines.some((l) => l.includes("token-expired"))).toBe(true);
    expect(lines.join("\n")).not.toContain("SECRET");
  });

  it("an { errors } result for the verifier itself is AuthUnavailableError", async () => {
    const { logger, lines } = memLogger();
    for (const reason of [
      "jwk-remote-failed-to-load",
      "jwk-failed-to-resolve",
      "jwk-remote-invalid",
      "jwk-remote-missing",
      undefined,
    ]) {
      const a = clerkWith(async () => fail(reason), logger);
      await expect(a.verify({ authorization: "Bearer tok-SECRET-2" })).rejects.toBeInstanceOf(AuthUnavailableError);
    }
    expect(lines.join("\n")).not.toContain("SECRET");
  });

  it("thrown failures are classified the same way and never leak the token", async () => {
    const { logger, lines } = memLogger();
    const bad = clerkWith(async () => {
      throw Object.assign(new Error("bad tok-SECRET-1"), { reason: "token-expired" });
    }, logger);
    expect(await bad.verify({ authorization: "Bearer tok-SECRET-1" })).toBeNull();
    const net = clerkWith(async () => {
      throw new TypeError("fetch failed tok-SECRET-3");
    }, logger);
    const err = await net.verify({ cookie: "__session=tok-SECRET-3", method: "GET" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AuthUnavailableError);
    expect((err as Error).message).not.toContain("SECRET");
    expect(lines.join("\n")).not.toContain("SECRET");
  });

  it("logs the reason-less unavailable warning at most once a minute", async () => {
    const { logger, lines } = memLogger();
    const a = clerkWith(async () => fail(undefined), logger);
    const t0 = Date.now();
    const now = vi.spyOn(Date, "now");
    try {
      now.mockReturnValue(t0);
      for (let i = 0; i < 5; i++) await a.verify({ authorization: "Bearer t" }).catch(() => undefined);
      expect(lines.filter((l) => l.includes("unavailable"))).toHaveLength(1);
      now.mockReturnValue(t0 + 61_000);
      await a.verify({ authorization: "Bearer t" }).catch(() => undefined);
      expect(lines.filter((l) => l.includes("unavailable"))).toHaveLength(2);
    } finally {
      now.mockRestore();
    }
  });
});

describe("clerk authenticator email verification", () => {
  it("uses the email_verified claim without a lookup", async () => {
    const { logger } = memLogger();
    const lookup = vi.fn(async (): Promise<ClerkUserFacts> => ({ email: "x@y.z", emailVerified: true }));
    const yes = clerkWith(async () => ok({ sub: "v1", email: "a@b.c", email_verified: true }), logger, lookup);
    expect(await yes.verify({ authorization: "Bearer t", method: "POST" })).toEqual({
      id: "v1",
      email: "a@b.c",
      emailVerified: true,
    });
    const no = clerkWith(async () => ok({ sub: "v2", email: "a@b.c", email_verified: false }), logger, lookup);
    expect((await no.verify({ authorization: "Bearer t", method: "POST" }))?.emailVerified).toBe(false);
    expect(lookup).not.toHaveBeenCalled();
  });

  it("looks the user up on mutating requests when the claim is missing and caches the answer", async () => {
    const { logger } = memLogger();
    let t = 1_000_000;
    const lookup = vi.fn(async (): Promise<ClerkUserFacts> => ({ email: "real@b.c", emailVerified: true }));
    const a = createClerkAuthenticator({
      secretKey: "sk_test_x",
      authorizedParties: [],
      logger,
      verify: async () => ok({ sub: "l1" }),
      lookupUser: lookup,
      now: () => t,
    });
    expect(await a.verify({ authorization: "Bearer t", method: "GET" })).toEqual({
      id: "l1",
      email: null,
      emailVerified: null,
    });
    expect(lookup).not.toHaveBeenCalled();
    expect(await a.verify({ authorization: "Bearer t", method: "POST" })).toEqual({
      id: "l1",
      email: "real@b.c",
      emailVerified: true,
    });
    await a.verify({ authorization: "Bearer t", method: "POST" });
    expect(lookup).toHaveBeenCalledTimes(1);
    t += VERIFIED_CACHE_TTL_MS + 1;
    await a.verify({ authorization: "Bearer t", method: "POST" });
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it("caches an unverified answer only briefly so a fresh verification is picked up", async () => {
    const { logger } = memLogger();
    let t = 1_000_000;
    let verified = false;
    const lookup = vi.fn(async (): Promise<ClerkUserFacts> => ({ email: "a@b.c", emailVerified: verified }));
    const a = createClerkAuthenticator({
      secretKey: "sk_test_x",
      authorizedParties: [],
      logger,
      verify: async () => ok({ sub: "l2", email: "a@b.c" }),
      lookupUser: lookup,
      now: () => t,
    });
    expect((await a.verify({ authorization: "Bearer t", method: "POST" }))?.emailVerified).toBe(false);
    verified = true;
    expect((await a.verify({ authorization: "Bearer t", method: "POST" }))?.emailVerified).toBe(false);
    t += UNVERIFIED_CACHE_TTL_MS + 1;
    expect((await a.verify({ authorization: "Bearer t", method: "POST" }))?.emailVerified).toBe(true);
  });

  it("a failed lookup leaves the status unknown and logs without the token", async () => {
    const { logger, lines } = memLogger();
    const a = clerkWith(
      async () => ok({ sub: "l3", email: "a@b.c" }),
      logger,
      async () => {
        throw new TypeError("fetch failed tok-SECRET-9");
      },
    );
    expect(await a.verify({ authorization: "Bearer tok-SECRET-9", method: "POST" })).toEqual({
      id: "l3",
      email: "a@b.c",
      emailVerified: null,
    });
    expect(lines.some((l) => l.includes("Clerk user lookup failed"))).toBe(true);
    expect(lines.join("\n")).not.toContain("SECRET");
  });
});

describe("fake authenticator", () => {
  const a = createFakeAuthenticator();
  it("accepts bearer and cookie formats", async () => {
    expect(await a.verify({ authorization: "Bearer fake:alice" })).toEqual({
      id: "alice",
      email: "alice@fake.local",
      emailVerified: true,
    });
    expect(await a.verify({ authorization: "Bearer fake:bob:admin" })).toEqual({
      id: "bob",
      email: "bob@fake.local",
      emailVerified: true,
    });
    expect(await a.verify({ cookie: "x=1; __session=fake:carol", method: "GET" })).toEqual({
      id: "carol",
      email: "carol@fake.local",
      emailVerified: true,
    });
  });
  it("honours the cookie for GET/HEAD only (CSRF): mutating requests need a Bearer token", async () => {
    const cookie = "__session=fake:carol";
    expect(await a.verify({ cookie, method: "HEAD" })).toEqual({
      id: "carol",
      email: "carol@fake.local",
      emailVerified: true,
    });
    for (const method of ["POST", "DELETE", "PUT", "PATCH", undefined]) {
      expect(await a.verify({ cookie, method }), String(method)).toBeNull();
    }
    expect(await a.verify({ cookie, method: "POST", authorization: "Bearer fake:dave" })).toEqual({
      id: "dave",
      email: "dave@fake.local",
      emailVerified: true,
    });
  });
  it("rejects invalid ids and foreign tokens", async () => {
    for (const t of ["fake:", "fake:a b", "fake:a/b", `fake:${"x".repeat(65)}`, "fake::admin", "real-token"]) {
      expect(await a.verify({ authorization: `Bearer ${t}` })).toBeNull();
    }
  });
});

describe("selectAuthenticator", () => {
  const base: AuthConfig = {
    authorizedParties: [],
    adminUserIds: [],
    termsVersion: "v1",
    fake: true,
  };
  const { logger } = memLogger();
  it("refuses fake in production unless ALLOW_FAKE_AUTH", () => {
    expect(() => selectAuthenticator(base, { nodeEnv: "production", allowFakeAuth: false }, logger)).toThrow(
      ConfigError,
    );
    expect(() => selectAuthenticator(base, { nodeEnv: "production", allowFakeAuth: true }, logger)).not.toThrow();
    expect(() => selectAuthenticator(base, { nodeEnv: "development", allowFakeAuth: false }, logger)).not.toThrow();
  });
  it("refuses fake auth on Heroku (DYNO / HEROKU_APP_NAME) regardless of ALLOW_FAKE_AUTH", () => {
    const dev = { nodeEnv: "development", allowFakeAuth: false };
    expect(() => selectAuthenticator(base, { ...dev, onHeroku: true }, logger)).toThrow(ConfigError);
    expect(() => selectAuthenticator(base, { ...dev, allowFakeAuth: true, onHeroku: true }, logger)).toThrow(
      ConfigError,
    );
    expect(() =>
      selectAuthenticator(base, { nodeEnv: "production", allowFakeAuth: true, onHeroku: true }, logger),
    ).toThrow(ConfigError);
    expect(() => selectAuthenticator(base, { ...dev, onHeroku: false }, logger)).not.toThrow();
  });
  it("requires Clerk keys otherwise", () => {
    const real = { ...base, fake: false };
    expect(() => selectAuthenticator(real, { nodeEnv: "production", allowFakeAuth: false }, logger)).toThrow(
      ConfigError,
    );
    expect(() =>
      selectAuthenticator({ ...real, clerkJwtKey: "pem" }, { nodeEnv: "production", allowFakeAuth: false }, logger),
    ).not.toThrow();
  });
});

function userRecord(over: Partial<UserRecord> = {}): UserRecord {
  return {
    id: "u",
    email: "u@example.com",
    role: "user",
    bannedAt: null,
    acceptedTermsVersion: "v1",
    acceptedTermsAt: null,
    createdAt: "t",
    emailVerified: true,
    ...over,
  };
}

function stubStore() {
  const upsert = vi.fn(async (u: AuthUser) => userRecord({ id: u.id, email: u.email }));
  const setRole = vi.fn(async () => undefined);
  const users = { upsertFromAuth: upsert, setRole } as unknown as UserStore;
  return { users, upsert, setRole };
}

function appWith(authenticator: { verify: () => Promise<AuthUser | null> }, users: UserStore, admins: string[]) {
  const app = new Hono<AppEnv>();
  app.onError((e) => {
    const h = toHttpError(e);
    if (!h) return errorResponse(500, "internal_error", "x");
    return errorResponse(h.status, h.code, h.message);
  });
  app.use("*", optionalAuth({ authenticator, users, adminUserIds: admins }));
  app.get("/me", requireUser(), (c) => c.json({ role: c.get("user")?.role }));
  app.get("/admin", requireAdmin(), (c) => c.json({ ok: true }));
  return app;
}

describe("middleware", () => {
  it("syncs the admin role both ways with ADMIN_USER_IDS", async () => {
    const setRole = vi.fn(async () => undefined);
    const upsertAs = (role: "user" | "admin") =>
      ({ upsertFromAuth: async (u: AuthUser) => userRecord({ id: u.id, role }), setRole }) as unknown as UserStore;
    const promote = appWith({ verify: async () => ({ id: "a", email: null }) }, upsertAs("user"), ["a"]);
    expect(await (await promote.request("/me")).json()).toEqual({ role: "admin" });
    expect(setRole).toHaveBeenLastCalledWith("a", "admin");
    const demote = appWith({ verify: async () => ({ id: "b", email: null }) }, upsertAs("admin"), ["a"]);
    expect(await (await demote.request("/me")).json()).toEqual({ role: "user" });
    expect(setRole).toHaveBeenLastCalledWith("b", "user");
    expect((await demote.request("/admin")).status).toBe(403);
    setRole.mockClear();
    const same = appWith({ verify: async () => ({ id: "a", email: null }) }, upsertAs("admin"), ["a"]);
    await same.request("/me");
    expect(setRole).not.toHaveBeenCalled();
  });

  it("requireUser answers 403 BANNED for a banned user", async () => {
    const users = {
      upsertFromAuth: async (u: AuthUser) => userRecord({ id: u.id, bannedAt: "t" }),
      setRole: async () => undefined,
    } as unknown as UserStore;
    const app = appWith({ verify: async () => ({ id: "z", email: null }) }, users, []);
    const r = await app.request("/me");
    expect(r.status).toBe(403);
    expect(((await r.json()) as { error: { code: string } }).error.code).toBe("BANNED");
  });

  it("requireAdmin answers 403 BANNED for a banned admin", async () => {
    const users = {
      upsertFromAuth: async (u: AuthUser) => userRecord({ id: u.id, role: "admin", bannedAt: "t" }),
      setRole: async () => undefined,
    } as unknown as UserStore;
    const app = appWith({ verify: async () => ({ id: "adm", email: null }) }, users, ["adm"]);
    const r = await app.request("/admin");
    expect(r.status).toBe(403);
    expect(((await r.json()) as { error: { code: string } }).error.code).toBe("BANNED");
  });

  it("upserts once per request and promotes configured admins", async () => {
    const { users, upsert, setRole } = stubStore();
    const app = appWith({ verify: async () => ({ id: "adm", email: null }) }, users, ["adm"]);
    const r = await app.request("/admin");
    expect(r.status).toBe(200);
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(setRole).toHaveBeenCalledWith("adm", "admin");
    const me = await app.request("/me");
    expect(await me.json()).toEqual({ role: "admin" });
  });

  it("requireUser 401 anonymous, 503 when auth down; requireAdmin 403 for users", async () => {
    const { users, upsert } = stubStore();
    const anon = appWith({ verify: async () => null }, users, []);
    const r1 = await anon.request("/me");
    expect(r1.status).toBe(401);
    expect(((await r1.json()) as { error: { code: string } }).error.code).toBe("UNAUTHENTICATED");
    expect(upsert).not.toHaveBeenCalled();

    const down = appWith(
      {
        verify: async () => {
          throw new AuthUnavailableError();
        },
      },
      users,
      [],
    );
    const r2 = await down.request("/me");
    expect(r2.status).toBe(503);
    expect(((await r2.json()) as { error: { code: string } }).error.code).toBe("AUTH_UNAVAILABLE");

    const plain = appWith({ verify: async () => ({ id: "x", email: null }) }, users, []);
    expect((await plain.request("/admin")).status).toBe(403);
    expect((await plain.request("/me")).status).toBe(200);
  });

  it("maps errors to HTTP statuses", () => {
    expect(toHttpError(new BannedError())?.status).toBe(403);
    expect(toHttpError(new TermsRequiredError())?.status).toBe(403);
    expect(toHttpError(new AuthUnavailableError())?.status).toBe(503);
    expect(toHttpError(new Error("x"))).toBeNull();
    expect(toHttpError(new HttpError(418, "X", "m"))?.status).toBe(418);
  });
});

describe("assertCanGenerate", () => {
  const cfg = { termsVersion: "v1" };
  it("orders banned before terms", () => {
    const worst = userRecord({ bannedAt: "t", acceptedTermsVersion: null });
    expect(() => assertCanGenerate(worst, cfg)).toThrow(BannedError);
    expect(() => assertCanGenerate({ ...worst, bannedAt: null }, cfg)).toThrow(TermsRequiredError);
    expect(() => assertCanGenerate(userRecord({ acceptedTermsVersion: "v0" }), cfg)).toThrow(TermsRequiredError);
  });
  it("lets any signed-in non-banned user who accepted the current terms generate", () => {
    expect(() => assertCanGenerate(userRecord(), cfg)).not.toThrow();
    expect(() => assertCanGenerate(userRecord({ role: "admin" }), cfg)).not.toThrow();
  });
});
