import type { MiddlewareHandler } from "hono";
import {
  AppError,
  AuthUnavailableError,
  BannedError,
  TermsRequiredError,
  UnauthenticatedError,
} from "../../core/errors";
import type { Authenticator } from "../../core/ports/auth";
import type { UserRecord, UserStore } from "../../core/ports/users";
import type { AppEnv } from "../http/env";
import { HttpError } from "../http/util";
import { assertEmailEligible } from "./email";

const authUnavailable = new WeakSet<Request>();

export function isAuthUnavailable(req: Request): boolean {
  return authUnavailable.has(req);
}

const STATUS: Record<string, number> = {
  UNAUTHENTICATED: 401,
  BANNED: 403,
  TERMS_REQUIRED: 403,
  EMAIL_UNVERIFIED: 403,
  EMAIL_DISPOSABLE: 403,
  FORBIDDEN: 403,
  AUTH_UNAVAILABLE: 503,
};

export function toHttpError(e: unknown): HttpError | null {
  if (e instanceof HttpError) return e;
  if (!(e instanceof AppError)) return null;
  const status = STATUS[e.code];
  return status === undefined ? null : new HttpError(status, e.code, e.message);
}

function mapped(e: UnauthenticatedError | AuthUnavailableError | BannedError): HttpError {
  const h = toHttpError(e);
  if (!h) throw e;
  return h;
}

export function optionalAuth(deps: {
  authenticator: Authenticator;
  users: UserStore;
  adminUserIds: string[];
}): MiddlewareHandler<AppEnv> {
  const admins = new Set(deps.adminUserIds);
  return async (c, next) => {
    let authUser = null;
    try {
      authUser = await deps.authenticator.verify({
        authorization: c.req.header("authorization"),
        cookie: c.req.header("cookie"),
        method: c.req.method,
      });
    } catch (e) {
      if (!(e instanceof AuthUnavailableError)) throw e;
      authUnavailable.add(c.req.raw);
    }
    if (authUser) {
      let user: UserRecord = await deps.users.upsertFromAuth(authUser);

      const want = admins.has(user.id) ? "admin" : "user";
      if (user.role !== want) {
        await deps.users.setRole(user.id, want);
        user = { ...user, role: want };
      }
      c.set("authUser", authUser);
      c.set("user", { ...user, emailVerified: authUser.emailVerified === undefined ? false : authUser.emailVerified });
    }
    await next();
  };
}

export function requireUser(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const user = c.get("user");
    if (!user) {
      throw mapped(isAuthUnavailable(c.req.raw) ? new AuthUnavailableError() : new UnauthenticatedError());
    }
    if (user.bannedAt !== null) throw mapped(new BannedError());
    await next();
  };
}

export function requireAdmin(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const user = c.get("user");
    if (!user) {
      throw mapped(isAuthUnavailable(c.req.raw) ? new AuthUnavailableError() : new UnauthenticatedError());
    }
    if (user.bannedAt !== null) throw mapped(new BannedError());
    if (user.role !== "admin") throw new HttpError(403, "FORBIDDEN", "Administrator access is required.");
    await next();
  };
}

export function assertCanGenerate(user: UserRecord, cfg: { termsVersion: string }): void {
  if (user.bannedAt !== null) throw new BannedError();
  if (user.acceptedTermsVersion !== cfg.termsVersion) throw new TermsRequiredError();
  assertEmailEligible(user);
}
