import { ConfigError } from "../../core/errors";
import type { Logger } from "../../core/ports";
import type { Authenticator } from "../../core/ports/auth";
import type { AuthConfig } from "../config";
import { createClerkAuthenticator } from "./clerk";
import { createFakeAuthenticator } from "./fake";

export function selectAuthenticator(
  cfg: AuthConfig,
  env: { nodeEnv: string; allowFakeAuth: boolean; onHeroku?: boolean },
  logger: Logger,
): Authenticator {
  if (cfg.fake) {
    if (env.onHeroku === true) {
      throw new ConfigError("Fake auth is never allowed on Heroku.");
    }
    if (env.nodeEnv === "production" && !env.allowFakeAuth) {
      throw new ConfigError("Fake auth is not allowed in production (set ALLOW_FAKE_AUTH=1 only for CI).");
    }
    return createFakeAuthenticator();
  }
  if (!cfg.clerkSecretKey && !cfg.clerkJwtKey) {
    throw new ConfigError("Clerk auth requires CLERK_SECRET_KEY or CLERK_JWT_KEY.");
  }
  return createClerkAuthenticator({
    secretKey: cfg.clerkSecretKey,
    jwtKey: cfg.clerkJwtKey,
    authorizedParties: cfg.authorizedParties,
    logger,
  });
}
