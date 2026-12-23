import { describe, expect, it, vi } from "vitest";
import type { Logger } from "../../../src/core/ports";
import {
  LOOKUP_FAILURE_BACKOFF_MS,
  createClerkAuthenticator,
  type ClerkUserFacts,
} from "../../../src/server/auth/clerk";

const silent: Logger = { info: () => {}, warn: () => {}, error: () => {}, child: () => silent };

type Lookup = (id: string) => Promise<ClerkUserFacts>;

function authWith(lookupUser: Lookup, claims: (token: string) => Record<string, unknown>, now?: () => number) {
  return createClerkAuthenticator({
    secretKey: "sk_test_x",
    authorizedParties: [],
    logger: silent,
    verify: async (token) => ({ data: claims(token) }),
    lookupUser,
    now,
  });
}

const bearer = (token: string, method = "POST") => ({ authorization: `Bearer ${token}`, method });

describe("clerk user lookup cache", () => {
  it("caps the cache at 10k users and evicts the oldest entry first", async () => {
    const lookup = vi.fn<Lookup>(async (id) => ({ email: `${id}@example.com`, emailVerified: true }));
    const a = authWith(
      lookup,
      (token) => ({ sub: token }),
      () => 1_000_000,
    );
    for (let i = 0; i <= 10_000; i++) await a.verify(bearer(`u${i}`));
    expect(lookup).toHaveBeenCalledTimes(10_001);

    lookup.mockClear();
    expect((await a.verify(bearer("u1")))?.email).toBe("u1@example.com");
    expect((await a.verify(bearer("u10000")))?.email).toBe("u10000@example.com");
    expect(lookup).not.toHaveBeenCalled();

    expect((await a.verify(bearer("u0")))?.email).toBe("u0@example.com");
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(lookup).toHaveBeenCalledWith("u0");
  });

  it("never looks the user up on GET, HEAD or OPTIONS, whatever the method casing", async () => {
    const lookup = vi.fn<Lookup>(async () => ({ email: "x@example.com", emailVerified: true }));
    const a = authWith(lookup, () => ({ sub: "safe1" }));
    for (const method of ["GET", "HEAD", "OPTIONS", "get", "head", "options"]) {
      expect(await a.verify(bearer("t", method))).toEqual({ id: "safe1", email: null, emailVerified: null });
    }
    expect(lookup).not.toHaveBeenCalled();
    await a.verify(bearer("t", "DELETE"));
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it("falls through to the lookup when the verified claim is present but the email is missing", async () => {
    const lookup = vi.fn<Lookup>(async () => ({ email: "looked@example.com", emailVerified: true }));
    const a = authWith(lookup, () => ({ sub: "c1", email_verified: true }));
    expect(await a.verify(bearer("t"))).toEqual({ id: "c1", email: "looked@example.com", emailVerified: true });
    expect(lookup).toHaveBeenCalledWith("c1");
  });

  it("concurrent requests for one user share a single lookup", async () => {
    let release: (v: ClerkUserFacts) => void = () => {};
    const lookup = vi.fn<Lookup>(
      () =>
        new Promise<ClerkUserFacts>((resolve) => {
          release = resolve;
        }),
    );
    const a = authWith(lookup, () => ({ sub: "same" }));
    const pending = Promise.all([a.verify(bearer("t")), a.verify(bearer("t")), a.verify(bearer("t"))]);
    await vi.waitFor(() => expect(lookup).toHaveBeenCalled());
    release({ email: "same@example.com", emailVerified: true });
    const results = await pending;
    expect(lookup).toHaveBeenCalledTimes(1);
    for (const r of results) expect(r).toEqual({ id: "same", email: "same@example.com", emailVerified: true });
    await a.verify(bearer("t"));
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it("concurrent requests share one failed lookup and the failure is retried only after the backoff", async () => {
    let t = 5_000_000;
    let fail = true;
    const lookup = vi.fn<Lookup>(async () => {
      if (fail) throw new Error("clerk down");
      return { email: "back@example.com", emailVerified: true };
    });
    const a = authWith(
      lookup,
      () => ({ sub: "nb1" }),
      () => t,
    );
    const first = await Promise.all([a.verify(bearer("t")), a.verify(bearer("t"))]);
    for (const r of first) expect(r).toEqual({ id: "nb1", email: null, emailVerified: null });
    expect(lookup).toHaveBeenCalledTimes(1);

    fail = false;
    t += LOOKUP_FAILURE_BACKOFF_MS - 1;
    expect((await a.verify(bearer("t")))?.emailVerified).toBeNull();
    expect(lookup).toHaveBeenCalledTimes(1);

    t += 2;
    expect(await a.verify(bearer("t"))).toEqual({ id: "nb1", email: "back@example.com", emailVerified: true });
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it("a failed lookup for one user does not block lookups for another", async () => {
    const lookup = vi.fn<Lookup>(async (id) => {
      if (id === "bad") throw new Error("clerk down");
      return { email: `${id}@example.com`, emailVerified: true };
    });
    const a = authWith(
      lookup,
      (token) => ({ sub: token }),
      () => 7_000_000,
    );
    expect((await a.verify(bearer("bad")))?.emailVerified).toBeNull();
    expect((await a.verify(bearer("good")))?.emailVerified).toBe(true);
    expect(lookup).toHaveBeenCalledTimes(2);
  });
});
