import { Hono, type MiddlewareHandler } from "hono";
import { describe, expect, it, vi } from "vitest";
import type { Logger } from "../../../src/core/ports";
import type { AuditLog } from "../../../src/core/ports/audit";
import type { CreditAdmin } from "../../../src/core/ports/credit-admin";
import type { UserRecord, UserStore } from "../../../src/core/ports/users";
import type { AdminEvrenQuotaResponse } from "../../../src/shared/contracts";
import { FakeClock } from "../../../src/server/adapters/clock";
import { createEvrenQuotaReader, type EvrenQuotaReader } from "../../../src/server/adapters/evren/quota";
import { createFakeQuotaReader } from "../../../src/server/fakes/fake-quota";
import type { AppEnv } from "../../../src/server/http/env";
import { createAdminRoutes } from "../../../src/server/http/routes/admin";
import { HttpError, errorResponse } from "../../../src/server/http/util";

const KEY = "sk-evren-QUOTASECRET9876";
const logger: Logger = { info: () => undefined, warn: () => undefined, error: () => undefined, child: () => logger };

function rec(role: "user" | "admin"): UserRecord {
  return {
    id: role,
    email: null,
    role,
    bannedAt: null,
    acceptedTermsVersion: null,
    acceptedTermsAt: null,
    createdAt: "2026-01-01T00:00:00Z",
  };
}

function build(actor: UserRecord | null, evrenQuota?: EvrenQuotaReader) {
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
        markAdminReviewed: unused,
        setModeration: unused,
        unlistCopies: unused,
        listPublicIdsByOwner: unused,
      },
      reports: { listOpen: unused, resolve: unused },
      artifacts: { exposeIfPublic: unused, withdraw: unused },
      credits: { searchUsers: unused, grant: unused } as CreditAdmin,
      audit: { record: unused, list: unused } as AuditLog,
      deleteJob: unused,
      requireAdmin,
      logger,
      ...(evrenQuota ? { evrenQuota } : {}),
    }),
  );
  app.onError((e) =>
    e instanceof HttpError ? errorResponse(e.status, e.code, e.message) : errorResponse(500, "internal_error", "x"),
  );
  return app;
}

const PATH = "/api/admin/evren-quota";

describe("GET /api/admin/evren-quota", () => {
  it("rejects anonymous callers and non-admins without reading the quota", async () => {
    const read = vi.fn(async () => {
      throw new Error("must not be called");
    });
    const reader: EvrenQuotaReader = { configured: true, read };
    expect((await build(null, reader).request(PATH)).status).toBe(401);
    expect((await build(rec("user"), reader).request(PATH)).status).toBe(403);
    expect(read).not.toHaveBeenCalled();
  });

  it("returns the fake quota to an admin", async () => {
    const res = await build(rec("admin"), createFakeQuotaReader(new FakeClock(0))).request(PATH);
    expect(res.status).toBe(200);
    const body = (await res.json()) as AdminEvrenQuotaResponse;
    expect(body.configured).toBe(true);
    expect(body.quota).toMatchObject({ dailyRemainingTokens: 25_000_000, concurrencyLimit: 8, windowMinutes: 5 });
  });

  it("reports an unconfigured EVREN account", async () => {
    const res = await build(rec("admin")).request(PATH);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ configured: false, quota: null });
  });

  it("answers 503 when EVREN cannot be read and never leaks the key", async () => {
    const fetchImpl: typeof fetch = async () =>
      new Response(JSON.stringify({ error: { message: KEY } }), { status: 500 });
    const reader = createEvrenQuotaReader({
      target: { baseUrl: "https://evren.test/v1", apiKey: KEY, fetch: fetchImpl },
      clock: new FakeClock(0),
      logger,
    });
    const res = await build(rec("admin"), reader).request(PATH);
    expect(res.status).toBe(503);
    const text = await res.text();
    expect(text).toContain("PROVIDER_UNAVAILABLE");
    expect(text).not.toContain(KEY);
  });

  it("returns only the parsed fields of a real response", async () => {
    const fetchImpl: typeof fetch = async () =>
      new Response(JSON.stringify({ daily_remaining_tokens: 5, remaining_cr: "999", api_key: KEY }), { status: 200 });
    const reader = createEvrenQuotaReader({
      target: { baseUrl: "https://evren.test/v1", apiKey: KEY, fetch: fetchImpl },
      clock: new FakeClock(0),
      logger,
    });
    const res = await build(rec("admin"), reader).request(PATH);
    const text = await res.text();
    expect(res.status).toBe(200);
    expect(text).not.toContain(KEY);
    expect(text).not.toContain("remaining_cr");
    expect((JSON.parse(text) as AdminEvrenQuotaResponse).quota?.dailyRemainingTokens).toBe(5);
  });
});
