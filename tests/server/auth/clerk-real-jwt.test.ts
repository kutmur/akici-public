import { createSign, generateKeyPairSync } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthUnavailableError } from "../../../src/core/errors";
import type { Logger } from "../../../src/core/ports";
import { createClerkAuthenticator } from "../../../src/server/auth";

const logger: Logger = { info: () => {}, warn: () => {}, error: () => {}, child: () => logger };

const b64u = (v: Buffer | string): string => Buffer.from(v).toString("base64url");

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = publicKey.export({ type: "spki", format: "pem" }).toString();

function sign(claims: Record<string, unknown>, key = privateKey): string {
  const head = b64u(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "ins_test", cat: "cl_B7d4PD111AAA" }));
  const body = b64u(JSON.stringify(claims));
  const sig = createSign("RSA-SHA256").update(`${head}.${body}`).sign(key);
  return `${head}.${body}.${b64u(sig)}`;
}

const now = Math.floor(Date.now() / 1000);
const good = { sub: "user_real", azp: "http://app.test", iat: now - 5, nbf: now - 5, exp: now + 300, email: "r@x.y" };

const auth = createClerkAuthenticator({ jwtKey: pem, authorizedParties: ["http://app.test"], logger });

describe("clerk authenticator with the real verifyToken", () => {
  it("a valid token yields the user", async () => {
    const u = await auth.verify({ authorization: `Bearer ${sign(good)}` });
    expect(u?.id).toBe("user_real");
  });

  it("an expired token is anonymous (not unavailable)", async () => {
    const t = sign({ ...good, iat: now - 600, nbf: now - 600, exp: now - 300 });
    expect(await auth.verify({ authorization: `Bearer ${t}` })).toBeNull();
  });

  it("a wrong authorized party is anonymous", async () => {
    const t = sign({ ...good, azp: "http://evil.test" });
    expect(await auth.verify({ authorization: `Bearer ${t}` })).toBeNull();
  });

  it("a bad signature is anonymous", async () => {
    const t = sign(good, other.privateKey);
    expect(await auth.verify({ authorization: `Bearer ${t}` })).toBeNull();
  });

  it("garbage is anonymous and never AuthUnavailableError", async () => {
    const r = await auth.verify({ authorization: "Bearer not.a.jwt" }).catch((e: unknown) => e);
    expect(r).not.toBeInstanceOf(AuthUnavailableError);
    expect(r).toBeNull();
  });
});

describe("clerk authenticator with the real verifyToken and an unreachable JWKS", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("maps a failing JWKS fetch to AuthUnavailableError (secretKey mode)", async () => {
    const fetchMock = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    vi.stubGlobal("fetch", fetchMock);
    const remote = createClerkAuthenticator({
      secretKey: "sk_test_unreachable_jwks_0123456789",
      authorizedParties: ["http://app.test"],
      logger,
    });
    const r = await remote.verify({ authorization: `Bearer ${sign(good)}` }).catch((e: unknown) => e);
    expect(r).toBeInstanceOf(AuthUnavailableError);
    expect(fetchMock).toHaveBeenCalled();
  });
});
