import { Hono, type MiddlewareHandler } from "hono";
import { describe, expect, it, vi } from "vitest";
import { RateLimitedError } from "../../../src/core/errors";
import type { LogFields, Logger } from "../../../src/core/ports";
import type { AuditEntryInput, AuditLog } from "../../../src/core/ports/audit";
import { InvalidCursorError, type CreditAdmin } from "../../../src/core/ports/credit-admin";
import type { QuotaService } from "../../../src/core/ports/quota";
import type { UserRecord, UserStore } from "../../../src/core/ports/users";
import { FakeClock } from "../../../src/server/adapters/clock";
import type { AuthConfig } from "../../../src/server/config";
import type { AppEnv } from "../../../src/server/http/env";
import { createAccountRoutes } from "../../../src/server/http/routes/account";
import { createAdminRoutes } from "../../../src/server/http/routes/admin";
import { HttpError, errorResponse } from "../../../src/server/http/util";

const TERMS = "2026-12-v2";
const CONSENT = { termsAccepted: true, crossBorderConsent: true, adult: true };

const logs: string[] = [];
function makeLogger(): Logger {
  const rec = (msg: string, f?: LogFields) => void logs.push(`${msg} ${JSON.stringify(f ?? {})}`);
  const l: Logger = { info: rec, warn: rec, error: rec, child: () => l };
  return l;
}

function user(over: Partial<UserRecord> = {}): UserRecord {
  return {
    id: "u1",
    email: "a@example.com",
    role: "user",
    bannedAt: null,
    acceptedTermsVersion: TERMS,
    acceptedTermsAt: null,
    createdAt: "2026-01-01T00:00:00Z",
    ...over,
  };
}

function makeUsers(over: Partial<UserStore> = {}, audit: AuditLog = auditStub()): UserStore {
  return {
    upsertFromAuth: vi.fn(),
    get: vi.fn(),
    acceptTerms: vi.fn(async () => undefined),
    setBanned: vi.fn(async () => undefined),
    setBannedAudited: vi.fn(async (_id, _banned, entry) => audit.record(entry)),
    setRole: vi.fn(),
    ...over,
  };
}

const auth: AuthConfig = {
  clerkPublishableKey: "pk_test_x",
  authorizedParties: [],
  adminUserIds: [],
  termsVersion: TERMS,
  fake: false,
};

const quota: QuotaService = {
  remaining: vi.fn(async ({ ownerId, kind }) => ({
    balance: kind === "system" ? 2 : 45,
    daily: kind === "system" ? 3 : 50,
    resetsAt: `reset-${ownerId}`,
  })),
};

function setUser(current: UserRecord | undefined): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const as = c.req.header("x-test-user");
    if (current) c.set("user", as ? { ...current, id: as } : current);
    await next();
  };
}
const requireUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!c.var.user) return errorResponse(401, "UNAUTHENTICATED", "Sign in first.");
  await next();
};
const requireAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!c.var.user) return errorResponse(401, "UNAUTHENTICATED", "Sign in first.");
  if (c.var.user.role !== "admin") return errorResponse(403, "FORBIDDEN", "Admins only.");
  await next();
};

function auditStub(over?: Partial<AuditLog>): AuditLog {
  return { record: async () => undefined, list: async () => ({ items: [], nextCursor: null }), ...over };
}

function build(opts: {
  audit?: Partial<AuditLog>;
  current?: UserRecord;
  users?: UserStore;
  spend?: { usd: number; cr: number | null };
  authCfg?: AuthConfig;
  turnstileDisabled?: boolean;
  owned?: string[];
  calls?: string[];
  withdrawFails?: string[];
  listFails?: boolean;
  credits?: CreditAdmin;
}) {
  const auditLog = auditStub(opts.audit);
  const users = opts.users ?? makeUsers({}, auditLog);
  const logger = makeLogger();
  const clock = new FakeClock(1_000_000);
  const app = new Hono<AppEnv>();
  app.use("*", setUser(opts.current));
  app.route(
    "/",
    createAccountRoutes({
      users,
      quota,
      spendRemaining: async () => opts.spend ?? { usd: 10, cr: null },
      llmInfo: async () => ({ models: [], defaultModel: null, geminiAvailable: false }),
      fallbackAvailable: false,
      reserveUsd: 0.5,
      auth: opts.authCfg ?? auth,
      abuse: { turnstileSiteKey: "ts_site", turnstileDisabled: opts.turnstileDisabled },
      logger,
      requireUser,
    }),
  );

  const unused = (): never => {
    throw new Error("not used in this test");
  };
  app.route(
    "/",
    createAdminRoutes({
      credits: opts.credits ?? {
        searchUsers: vi.fn(async () => ({ items: [], nextCursor: null })),
        grant: vi.fn(async () => null),
      },
      users,
      jobStore: {
        get: unused,
        getBySlug: unused,
        setVisibility: async (id: string, v: string) => {
          opts.calls?.push(`vis:${id}:${v}`);
          return true;
        },
        setModeration: unused,
        markAdminReviewed: unused,
        unlistCopies: async (id: string) => {
          opts.calls?.push(`unlist:${id}`);
          return 0;
        },
        listPublicIdsByOwner: async () => {
          if (opts.listFails) throw new Error("db down");
          return opts.owned ?? [];
        },
      },
      reports: { listOpen: unused, resolve: unused },
      deleteJob: unused,
      artifacts: {
        exposeIfPublic: unused,
        withdraw: async (id: string) => {
          if (opts.withdrawFails?.includes(id)) throw new Error("boom");
          opts.calls?.push(`withdraw:${id}`);
        },
      },
      audit: auditLog,
      requireAdmin,
      logger,
    }),
  );
  app.onError((e) => {
    if (e instanceof RateLimitedError) {
      const res = errorResponse(429, "RATE_LIMITED", e.message, { retryAfterSec: e.retryAfterSec });
      res.headers.set("retry-after", String(e.retryAfterSec));
      return res;
    }
    return e instanceof HttpError
      ? errorResponse(e.status, e.code, e.message)
      : errorResponse(500, "internal_error", "x");
  });
  return { app, users, clock };
}

const post = (body: unknown, headers: Record<string, string> = {}): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json", ...headers },
  body: typeof body === "string" ? body : JSON.stringify(body),
});

describe("GET /api/config", () => {
  it("returns the public config", async () => {
    const { app } = build({});
    const res = await app.request("/api/config");
    expect(await res.json()).toEqual({
      clerkPublishableKey: "pk_test_x",
      turnstileSiteKey: "ts_site",
      fakeAuth: false,
      termsVersion: TERMS,
      sentry: null,
      analytics: false,
    });
  });
  it("uses nulls when keys are unset", async () => {
    const { app } = build({ authCfg: { ...auth, clerkPublishableKey: undefined, fake: true } });
    const body = (await (await app.request("/api/config")).json()) as Record<string, unknown>;
    expect(body.clerkPublishableKey).toBeNull();
    expect(body.fakeAuth).toBe(true);
  });
  it("hides the Turnstile site key when DISABLE_TURNSTILE=1", async () => {
    const { app } = build({ turnstileDisabled: true });
    const body = (await (await app.request("/api/config")).json()) as Record<string, unknown>;
    expect(body.turnstileSiteKey).toBeNull();
    expect(body.clerkPublishableKey).toBe("pk_test_x");
  });
  it("hides both site keys in fake mode so the SPA uses the fake tokens", async () => {
    const { app } = build({ authCfg: { ...auth, clerkPublishableKey: "pk_test_real", fake: true } });
    const body = (await (await app.request("/api/config")).json()) as Record<string, unknown>;
    expect(body.clerkPublishableKey).toBeNull();
    expect(body.turnstileSiteKey).toBeNull();
  });
});

describe("GET /api/me", () => {
  it("signed out", async () => {
    const { app } = build({});
    const body = await (await app.request("/api/me")).json();
    expect(body).toMatchObject({ user: null, needsSignIn: true, quota: null, capacityLeft: true, termsVersion: TERMS });
  });
  it("signed in, all clear, with per-owner quota", async () => {
    const { app } = build({ current: user() });
    const body = await (await app.request("/api/me")).json();
    expect(body).toMatchObject({
      user: { id: "u1", role: "user", termsAccepted: true, banned: false },
      needsSignIn: false,
      needsTerms: false,
      quota: { balance: 2, daily: 3, resetsAt: "reset-u1" },
    });
    expect(quota.remaining).toHaveBeenCalledWith({ ownerId: "u1", kind: "system" });
  });
  it("needsTerms only follows the accepted terms version", async () => {
    const { app } = build({ current: user({ acceptedTermsVersion: "old" }) });
    const body = (await (await app.request("/api/me")).json()) as Record<string, unknown>;
    expect(body).toMatchObject({ needsTerms: true });
    expect(body).not.toHaveProperty("needsInvite");
    expect(body).not.toHaveProperty("inviteOnly");
  });
  it("reports banned and no capacity", async () => {
    const { app } = build({ current: user({ bannedAt: "2026-02-01T00:00:00Z" }), spend: { usd: 0.1, cr: null } });
    expect(await (await app.request("/api/me")).json()).toMatchObject({
      user: { banned: true },
      capacityLeft: false,
    });
    const b2 = build({ spend: { usd: 10, cr: 0 } });
    expect(await (await b2.app.request("/api/me")).json()).toMatchObject({ capacityLeft: false });
  });
});

describe("removed invite endpoints", () => {
  it("POST /api/invites/redeem and /api/admin/invites no longer exist", async () => {
    const { app } = build({ current: user({ role: "admin" }) });
    expect((await app.request("/api/invites/redeem", post({ code: "AKICI-AAAA-BBBB" }))).status).toBe(404);
    expect((await app.request("/api/admin/invites")).status).toBe(404);
    expect((await app.request("/api/admin/invites", post({ uses: 3 }))).status).toBe(404);
  });
});

describe("POST /api/terms/accept", () => {
  it("accepts the current version", async () => {
    const { app, users } = build({ current: user() });
    const res = await app.request("/api/terms/accept", post({ version: TERMS, ...CONSENT }));
    expect(res.status).toBe(200);
    expect(users.acceptTerms).toHaveBeenCalledWith("u1", TERMS);
  });
  it("rejects a body that is not a JSON object", async () => {
    for (const raw of ["not json", "[1]", "null", "7"]) {
      const { app, users } = build({ current: user() });
      const res = await app.request("/api/terms/accept", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: raw,
      });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe("INVALID_INPUT");
      expect(users.acceptTerms).not.toHaveBeenCalled();
    }
  });
  it.each(["termsAccepted", "crossBorderConsent", "adult"] as const)(
    "rejects when %s is missing or false",
    async (key) => {
      for (const value of [false, undefined, "true"]) {
        const { app, users } = build({ current: user() });
        const res = await app.request("/api/terms/accept", post({ version: TERMS, ...CONSENT, [key]: value }));
        expect(res.status).toBe(400);
        expect(((await res.json()) as { error: { code: string } }).error.code).toBe("CONSENT_REQUIRED");
        expect(users.acceptTerms).not.toHaveBeenCalled();
      }
    },
  );
  it("rejects a stale version", async () => {
    const { app, users } = build({ current: user() });
    const res = await app.request("/api/terms/accept", post({ version: "old", ...CONSENT }));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("INVALID_INPUT");
    expect(users.acceptTerms).not.toHaveBeenCalled();
  });
});

describe("admin routes", () => {
  it("403 for non-admins, 401 when signed out", async () => {
    const { app, users } = build({ current: user() });
    expect((await app.request("/api/admin/users/u2/ban", { method: "POST" })).status).toBe(403);
    expect(users.setBannedAudited).not.toHaveBeenCalled();
    expect((await build({}).app.request("/api/admin/users/u2/ban", { method: "POST" })).status).toBe(401);
  });
  it("bans with 200 and unbans with 204", async () => {
    const { app, users } = build({ current: user({ id: "admin1", role: "admin" }) });
    expect((await app.request("/api/admin/users/u2/ban", { method: "POST" })).status).toBe(200);
    expect(users.setBannedAudited).toHaveBeenCalledWith("u2", true, expect.objectContaining({ action: "user.ban" }));
    expect((await app.request("/api/admin/users/u2/unban", { method: "POST" })).status).toBe(204);
    expect(users.setBannedAudited).toHaveBeenCalledWith("u2", false, expect.objectContaining({ action: "user.unban" }));
    expect((await app.request("/api/admin/users/admin1/ban", { method: "POST" })).status).toBe(400);
  });
  it("ban withdraws every public item of the user and unban does not restore", async () => {
    const calls: string[] = [];
    const { app } = build({ current: user({ id: "admin1", role: "admin" }), owned: ["j1", "j2"], calls });
    const banned = await app.request("/api/admin/users/u2/ban", { method: "POST" });
    expect(banned.status).toBe(200);
    expect(await banned.json()).toEqual({ banned: true, withdrawn: 2, failed: 0, listFailed: false });
    expect(calls).toEqual([
      "vis:j1:unlisted",
      "withdraw:j1",
      "unlist:j1",
      "vis:j2:unlisted",
      "withdraw:j2",
      "unlist:j2",
    ]);
    calls.length = 0;
    expect((await app.request("/api/admin/users/u2/unban", { method: "POST" })).status).toBe(204);
    expect(calls).toEqual([]);
  });

  it("ban still succeeds and continues when withdrawing one item fails", async () => {
    const calls: string[] = [];
    const { app } = build({
      current: user({ id: "admin1", role: "admin" }),
      owned: ["j1", "j2"],
      calls,
      withdrawFails: ["j1"],
    });
    const res = await app.request("/api/admin/users/u2/ban", { method: "POST" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ banned: true, withdrawn: 1, failed: 1, listFailed: false });
    expect(calls).toContain("withdraw:j2");
    expect(calls).toContain("unlist:j2");
  });

  it("ban commits and reports listFailed when listing the owner's items fails", async () => {
    const { app, users } = build({ current: user({ id: "admin1", role: "admin" }), listFails: true });
    const res = await app.request("/api/admin/users/u2/ban", { method: "POST" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ banned: true, withdrawn: 0, failed: 0, listFailed: true });
    expect(users.setBannedAudited).toHaveBeenCalledWith("u2", true, expect.anything());
  });

  it("records an audit entry for bans, and fails the mutation when the audit write fails", async () => {
    const recorded: AuditEntryInput[] = [];
    const { app } = build({
      current: user({ id: "admin1", role: "admin" }),
      audit: { record: async (e) => void recorded.push(e) },
    });
    await app.request("/api/admin/users/u2/ban", { method: "POST" });
    await app.request("/api/admin/users/u2/unban", { method: "POST" });
    expect(recorded.map((e) => [e.actorId, e.action, e.targetType])).toEqual([
      ["admin1", "user.ban", "user"],
      ["admin1", "user.unban", "user"],
    ]);
    const failing = build({
      current: user({ id: "admin1", role: "admin" }),
      audit: {
        record: async () => {
          throw new Error("db down");
        },
      },
    });
    expect((await failing.app.request("/api/admin/users/u2/ban", { method: "POST" })).status).toBe(500);
  });
  it("GET /api/admin/audit is admin only and pages", async () => {
    const list = vi.fn(async () => ({ items: [], nextCursor: "7" }));
    const asUser = build({ current: user(), audit: { list } });
    expect((await asUser.app.request("/api/admin/audit")).status).toBe(403);
    expect(list).not.toHaveBeenCalled();
    const asAdmin = build({ current: user({ role: "admin" }), audit: { list } });
    const res = await asAdmin.app.request("/api/admin/audit?cursor=9");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ items: [], nextCursor: "7" });
    expect(list).toHaveBeenCalledWith({ limit: 50, cursor: "9" });
    expect((await asAdmin.app.request(`/api/admin/audit?cursor=${"9".repeat(300)}`)).status).toBe(400);
  });

  it("answers 400 INVALID_INPUT when the users cursor is malformed or in the old ISO format", async () => {
    const searchUsers = vi.fn(async (_q: string, o: { limit: number; cursor?: string }) => {
      if (o.cursor !== undefined && !/^\d+\|.+$/.test(o.cursor)) throw new InvalidCursorError();
      return { items: [], nextCursor: null };
    });
    const asAdmin = build({
      current: user({ role: "admin" }),
      credits: { searchUsers, grant: vi.fn(async () => null) },
    });
    for (const cursor of ["garbage", "2026-12-14T10:00:00.000Z|u1"]) {
      const res = await asAdmin.app.request(`/api/admin/users?cursor=${encodeURIComponent(cursor)}`);
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: { code: "INVALID_INPUT" } });
    }
    expect((await asAdmin.app.request("/api/admin/users?cursor=1700000000000%7Cu1")).status).toBe(200);
  });
});
