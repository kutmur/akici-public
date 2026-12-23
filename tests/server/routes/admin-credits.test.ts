import { Hono, type MiddlewareHandler } from "hono";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { RateLimitedError } from "../../../src/core/errors";
import type { Logger } from "../../../src/core/ports";
import type { AuditEntry } from "../../../src/core/ports/audit";
import type { UserRecord, UserStore } from "../../../src/core/ports/users";
import { FakeClock } from "../../../src/server/adapters/clock";
import { PgCreditAdmin } from "../../../src/server/db/adapters/credit-admin";
import { PgAuditLog } from "../../../src/server/db/adapters/audit-log";
import { PgQuotaService } from "../../../src/server/db/adapters/quota";
import type { DbHandle } from "../../../src/server/db/client";
import { creditBalances } from "../../../src/server/db/schema";
import { createTestDb } from "../../../src/server/db/testing";
import type { AppEnv } from "../../../src/server/http/env";
import { createAdminRoutes } from "../../../src/server/http/routes/admin";
import { HttpError, errorResponse } from "../../../src/server/http/util";
import { seedUser } from "../db/pg-factory";

const logger: Logger = { info: () => undefined, warn: () => undefined, error: () => undefined, child: () => logger };

function rec(role: "user" | "admin", id: string): UserRecord {
  return {
    id,
    email: null,
    role,
    bannedAt: null,
    acceptedTermsVersion: null,
    acceptedTermsAt: null,
    createdAt: "2026-01-01T00:00:00Z",
  };
}

let h: DbHandle;
beforeAll(async () => {
  h = await createTestDb();
  await seedUser(h.db, "target");
  await seedUser(h.db, "adm");
});
afterAll(() => h.close());

function build(actor: UserRecord | null) {
  const clock = new FakeClock(Date.parse("2026-12-06T10:00:00Z"));
  const config = { daily: 3 };
  const credits = new PgCreditAdmin(h.db, config, clock);
  const audit = new PgAuditLog(h.db);
  const requireAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
    if (!c.var.user) return errorResponse(401, "UNAUTHENTICATED", "Sign in first.");
    if (c.var.user.role !== "admin") return errorResponse(403, "FORBIDDEN", "Admins only.");
    await next();
  };
  const unused = (): never => {
    throw new Error("unused");
  };
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    if (actor) c.set("user", actor);
    await next();
  });
  app.route(
    "/",
    createAdminRoutes({
      users: {} as UserStore,
      jobStore: {
        get: unused,
        getBySlug: unused,
        setVisibility: unused,
        setModeration: unused,
        markAdminReviewed: unused,
        unlistCopies: unused,
        listPublicIdsByOwner: unused,
      },
      reports: { listOpen: unused, resolve: unused },
      deleteJob: unused,
      artifacts: { exposeIfPublic: unused, withdraw: unused },
      credits,
      audit,
      requireAdmin,
      logger,
    }),
  );
  app.onError((e) => {
    if (e instanceof RateLimitedError) return errorResponse(429, "RATE_LIMITED", e.message);
    return e instanceof HttpError
      ? errorResponse(e.status, e.code, e.message)
      : errorResponse(500, "internal_error", "x");
  });
  return { app, quota: new PgQuotaService(h.db, config, clock) };
}

const grant = (app: Hono<AppEnv>, id: string, body: unknown) =>
  app.request(`/api/admin/users/${id}/credits`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

describe("admin credit endpoints", () => {
  it("rejects anonymous callers with 401 and non-admins with 403 without touching balances", async () => {
    const anon = build(null).app;
    expect((await grant(anon, "target", { add: 5 })).status).toBe(401);
    expect((await anon.request("/api/admin/users?q=target")).status).toBe(401);
    const user = build(rec("user", "target")).app;
    expect((await grant(user, "target", { add: 500 })).status).toBe(403);
    expect((await grant(user, "adm", { add: 500 })).status).toBe(403);
    expect((await user.request("/api/admin/users?q=target")).status).toBe(403);
    const { quota } = build(rec("admin", "adm"));
    expect((await quota.remaining({ ownerId: "target", kind: "system" })).balance).toBe(3);
  });

  it.each([[0], [-1], [1001], [1.5], ["10"], [null], [Number.MAX_SAFE_INTEGER], [1e21], [{}], [[5]]])(
    "rejects add=%j with 400",
    async (add) => {
      const { app } = build(rec("admin", "adm"));
      expect((await grant(app, "target", { add })).status).toBe(400);
    },
  );

  it("rejects a missing add, malformed JSON and non-object bodies with 400", async () => {
    const { app } = build(rec("admin", "adm"));
    expect((await grant(app, "target", {})).status).toBe(400);
    expect((await grant(app, "target", "{nope")).status).toBe(400);
    expect((await grant(app, "target", "[1]")).status).toBe(400);
  });

  it("404s for an unknown user and writes no audit row", async () => {
    const { app } = build(rec("admin", "adm"));
    const before = await h.db.execute(`select count(*)::int as n from audit_log`);
    expect((await grant(app, "ghost", { add: 5 })).status).toBe(404);
    const after = await h.db.execute(`select count(*)::int as n from audit_log`);
    expect(after).toEqual(before);
  });

  it("grants, returns before and after, audits, and the target sees the new balance", async () => {
    const { app, quota } = build(rec("admin", "adm"));
    const res = await grant(app, "target", { add: 20 });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ before: 3, after: 23 });
    expect((await quota.remaining({ ownerId: "target", kind: "system" })).balance).toBe(23);
    const list = await new PgAuditLog(h.db).list({ limit: 5 });
    const entry = list.items.find((i: AuditEntry) => i.action === "credits.grant");
    expect(entry).toMatchObject({ actorId: "adm", targetId: "target", meta: { add: 20, before: 3, after: 23 } });
  });

  it("rejects a grant that would exceed the balance cap with 400", async () => {
    await h.db.insert(creditBalances).values({ ownerId: "capped", balance: 99_999, lastTopupDay: "2026-12-06" });
    await seedUser(h.db, "capped");
    const { app, quota } = build(rec("admin", "adm"));
    expect((await grant(app, "capped", { add: 5 })).status).toBe(400);
    expect((await quota.remaining({ ownerId: "capped", kind: "system" })).balance).toBe(99_999);
  });

  it("lists matching users with minimal fields only", async () => {
    const { app } = build(rec("admin", "adm"));
    const res = await app.request("/api/admin/users?q=target");
    const body = (await res.json()) as { items: Array<Record<string, unknown>>; nextCursor: string | null };
    expect(body.items).toHaveLength(1);
    expect(Object.keys(body.items[0] ?? {}).sort()).toEqual(["balance", "bannedAt", "createdAt", "email", "id"]);
    expect((await app.request(`/api/admin/users?q=${"x".repeat(201)}`)).status).toBe(400);
  });

  it("rate-limits grants per admin", async () => {
    const { app } = build(rec("admin", "adm"));
    const statuses: number[] = [];
    for (let i = 0; i < 32; i++) statuses.push((await grant(app, "target", { add: 1 })).status);
    expect(statuses.slice(0, 30).every((s) => s === 200)).toBe(true);
    expect(statuses.slice(30)).toEqual([429, 429]);
    vi.restoreAllMocks();
  });
});
