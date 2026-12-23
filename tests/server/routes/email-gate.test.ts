import { count } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthUser, Authenticator } from "../../../src/core/ports/auth";
import type { Logger } from "../../../src/core/ports";
import { createClerkAuthenticator, type ClerkUserFacts } from "../../../src/server/auth/clerk";
import { jobs } from "../../../src/server/db/schema";
import { makeRig, TEST_USER, type Rig } from "../phase3/support";

let rig: Rig;
beforeEach(async () => {
  rig = await makeRig();
});
afterEach(() => rig.cleanup());

function sessionAs(user: Omit<AuthUser, "id">): Authenticator {
  return { verify: async () => ({ id: TEST_USER, ...user }) };
}

async function jobRows(): Promise<number> {
  const [r] = await rig.db.db.select({ n: count() }).from(jobs);
  return r?.n ?? 0;
}

const codeOf = (json: Record<string, unknown>): unknown => (json.error as { code?: unknown } | undefined)?.code;

describe("POST /api/jobs email gate", () => {
  it("refuses an unverified email with 403 EMAIL_UNVERIFIED and debits nothing", async () => {
    const b = await rig.boot({}, { authenticator: sessionAs({ email: "tester@example.com", emailVerified: false }) });
    const before = await b.c.ledger.get("system", TEST_USER);
    const r = await b.post();
    expect(r.status).toBe(403);
    expect(codeOf(r.json)).toBe("EMAIL_UNVERIFIED");
    expect(await b.c.ledger.get("system", TEST_USER)).toBe(before);
    expect(await jobRows()).toBe(0);
    expect(await rig.reservations()).toBe(0);
  });

  it("refuses a session without a verification flag", async () => {
    const b = await rig.boot({}, { authenticator: sessionAs({ email: "tester@example.com" }) });
    const r = await b.post();
    expect(r.status).toBe(403);
    expect(codeOf(r.json)).toBe("EMAIL_UNVERIFIED");
  });

  it("answers 503 AUTH_UNAVAILABLE when the verification status cannot be read", async () => {
    const b = await rig.boot({}, { authenticator: sessionAs({ email: "tester@example.com", emailVerified: null }) });
    const r = await b.post();
    expect(r.status).toBe(503);
    expect(codeOf(r.json)).toBe("AUTH_UNAVAILABLE");
    expect(await jobRows()).toBe(0);
  });

  it("refuses a verified disposable address with 403 EMAIL_DISPOSABLE", async () => {
    const b = await rig.boot({}, { authenticator: sessionAs({ email: "tester@mailinator.com", emailVerified: true }) });
    const before = await b.c.ledger.get("system", TEST_USER);
    const r = await b.post();
    expect(r.status).toBe(403);
    expect(codeOf(r.json)).toBe("EMAIL_DISPOSABLE");
    expect(await b.c.ledger.get("system", TEST_USER)).toBe(before);
    expect(await jobRows()).toBe(0);
  });

  it("lets a verified permanent address through", async () => {
    const b = await rig.boot({}, { authenticator: sessionAs({ email: "tester@example.com", emailVerified: true }) });
    const r = await b.post();
    expect(r.status).toBe(202);
    await b.finish(r.json.job!.id);
  });

  it("stores the email from the Clerk lookup so the disposable check refuses it", async () => {
    const silent: Logger = { info: () => {}, warn: () => {}, error: () => {}, child: () => silent };
    const lookupUser = vi.fn(async (): Promise<ClerkUserFacts> => ({
      email: "burner@mailinator.com",
      emailVerified: true,
    }));
    const authenticator = createClerkAuthenticator({
      secretKey: "sk_test_x",
      authorizedParties: [],
      logger: silent,
      verify: async () => ({ data: { sub: TEST_USER } }),
      lookupUser,
    });
    const b = await rig.boot({}, { authenticator });
    const before = await b.c.ledger.get("system", TEST_USER);
    const r = await b.post();
    expect(r.status).toBe(403);
    expect(codeOf(r.json)).toBe("EMAIL_DISPOSABLE");
    expect(lookupUser).toHaveBeenCalledWith(TEST_USER);
    expect((await b.c.users.get(TEST_USER))?.email).toBe("burner@mailinator.com");
    expect(await b.c.ledger.get("system", TEST_USER)).toBe(before);
    expect(await jobRows()).toBe(0);
  });
});
