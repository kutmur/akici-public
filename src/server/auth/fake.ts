import type { AuthUser, Authenticator } from "../../core/ports/auth";
import { extractToken, parseFakeToken } from "./tokens";

export function createFakeAuthenticator(): Authenticator {
  return {
    async verify(req): Promise<AuthUser | null> {
      const token = extractToken(req);
      if (!token) return null;
      const parsed = parseFakeToken(token);
      if (!parsed) return null;
      return { id: parsed.id, email: `${parsed.id}@fake.local`, emailVerified: true };
    },
  };
}
