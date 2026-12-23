import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import {
  AuthUnavailableError,
  EmailDisposableError,
  EmailUnverifiedError,
  TermsRequiredError,
} from "../../../src/core/errors";
import type { AuthUser } from "../../../src/core/ports/auth";
import type { UserRecord, UserStore } from "../../../src/core/ports/users";
import { DISPOSABLE_EMAIL_DOMAINS, emailDomain, isDisposableEmail } from "../../../src/server/abuse/disposable-domains";
import { assertCanGenerate, optionalAuth, toHttpError } from "../../../src/server/auth";
import { assertEmailEligible } from "../../../src/server/auth/email";
import type { AppEnv } from "../../../src/server/http/env";

function record(over: Partial<UserRecord> = {}): UserRecord {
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

const cfg = { termsVersion: "v1" };

describe("disposable email domains", () => {
  it("has a few hundred lower-case entries", () => {
    expect(DISPOSABLE_EMAIL_DOMAINS.size).toBeGreaterThanOrEqual(200);
    for (const d of DISPOSABLE_EMAIL_DOMAINS) expect(d).toBe(d.toLowerCase());
  });

  it("matches the domain and its subdomains case-insensitively", () => {
    expect(isDisposableEmail("a@mailinator.com")).toBe(true);
    expect(isDisposableEmail("a@MAILINATOR.COM")).toBe(true);
    expect(isDisposableEmail("a@x.yopmail.com")).toBe(true);
    expect(isDisposableEmail("a@guerrillamail.com.")).toBe(true);
    expect(isDisposableEmail("a@gmail.com")).toBe(false);
    expect(isDisposableEmail("a@notmailinator.co")).toBe(false);
    expect(isDisposableEmail("a@fake.local")).toBe(false);
    expect(isDisposableEmail("no-at-sign")).toBe(false);
  });

  it("extracts the domain after the last @", () => {
    expect(emailDomain("a@b@Example.ORG")).toBe("example.org");
    expect(emailDomain("@x.com")).toBeNull();
    expect(emailDomain("a@")).toBeNull();
  });
});

describe("assertEmailEligible", () => {
  it("accepts a verified permanent address", () => {
    expect(() => assertEmailEligible(record())).not.toThrow();
  });

  it("refuses unverified, missing and unknown verification", () => {
    expect(() => assertEmailEligible(record({ emailVerified: false }))).toThrow(EmailUnverifiedError);
    expect(() => assertEmailEligible(record({ emailVerified: undefined }))).toThrow(EmailUnverifiedError);
    expect(() => assertEmailEligible(record({ email: null }))).toThrow(EmailUnverifiedError);
    expect(() => assertEmailEligible(record({ emailVerified: null }))).toThrow(AuthUnavailableError);
  });

  it("refuses a disposable domain even when verified", () => {
    expect(() => assertEmailEligible(record({ email: "x@10minutemail.com" }))).toThrow(EmailDisposableError);
  });

  it("maps to 403 EMAIL_UNVERIFIED and 403 EMAIL_DISPOSABLE", () => {
    expect(toHttpError(new EmailUnverifiedError())).toMatchObject({ status: 403, code: "EMAIL_UNVERIFIED" });
    expect(toHttpError(new EmailDisposableError())).toMatchObject({ status: 403, code: "EMAIL_DISPOSABLE" });
  });
});

describe("assertCanGenerate email gate", () => {
  it("runs after the terms check", () => {
    expect(() => assertCanGenerate(record({ acceptedTermsVersion: null, emailVerified: false }), cfg)).toThrow(
      TermsRequiredError,
    );
    expect(() => assertCanGenerate(record({ emailVerified: false }), cfg)).toThrow(EmailUnverifiedError);
    expect(() => assertCanGenerate(record({ email: "x@yopmail.com" }), cfg)).toThrow(EmailDisposableError);
    expect(() => assertCanGenerate(record(), cfg)).not.toThrow();
  });
});

describe("optionalAuth carries the session verification onto the user", () => {
  function appFor(authUser: AuthUser) {
    const users = {
      upsertFromAuth: async (u: AuthUser): Promise<UserRecord> => record({ id: u.id, emailVerified: undefined }),
      setRole: async () => undefined,
    } as unknown as UserStore;
    const app = new Hono<AppEnv>();
    app.use("*", optionalAuth({ authenticator: { verify: async () => authUser }, users, adminUserIds: [] }));
    app.get("/v", (c) => c.json({ v: c.get("user")?.emailVerified }));
    return app;
  }

  it("copies true, false and null and treats a missing flag as unverified", async () => {
    const read = async (a: AuthUser): Promise<unknown> =>
      ((await (await appFor(a).request("/v")).json()) as { v: unknown }).v;
    expect(await read({ id: "a", email: "a@b.c", emailVerified: true })).toBe(true);
    expect(await read({ id: "a", email: "a@b.c", emailVerified: false })).toBe(false);
    expect(await read({ id: "a", email: "a@b.c", emailVerified: null })).toBeNull();
    expect(await read({ id: "a", email: "a@b.c" })).toBe(false);
  });
});
