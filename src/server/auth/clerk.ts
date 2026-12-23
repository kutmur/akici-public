import { createClerkClient, verifyToken as clerkVerifyToken } from "@clerk/backend";
import { AuthUnavailableError } from "../../core/errors";
import type { Logger } from "../../core/ports";
import type { AuthUser, Authenticator } from "../../core/ports/auth";
import { extractToken } from "./tokens";

export interface ClerkVerifyOptions {
  secretKey?: string;
  jwtKey?: string;
  authorizedParties?: string[];
}

export interface ClerkAuthOptions {
  secretKey?: string;
  jwtKey?: string;
  authorizedParties: string[];
  logger: Logger;

  verify?: (token: string, opts: ClerkVerifyOptions) => Promise<unknown>;

  lookupUser?: (id: string) => Promise<ClerkUserFacts>;

  now?: () => number;
}

export interface ClerkUserFacts {
  email: string | null;
  emailVerified: boolean;
}

export const VERIFIED_CACHE_TTL_MS = 5 * 60_000;
export const UNVERIFIED_CACHE_TTL_MS = 30_000;
export const LOOKUP_FAILURE_BACKOFF_MS = 5_000;
const MAX_CACHED_USERS = 10_000;
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function clerkLookup(secretKey: string): (id: string) => Promise<ClerkUserFacts> {
  const client = createClerkClient({ secretKey });
  return async (id) => {
    const user = await client.users.getUser(id);
    const primary = user.primaryEmailAddress;
    return {
      email: primary?.emailAddress ?? null,
      emailVerified: primary?.verification?.status === "verified",
    };
  };
}

function verifiedClaim(claims: Record<string, unknown>): boolean | undefined {
  const v = claims.email_verified ?? claims.primary_email_verified;
  return typeof v === "boolean" ? v : undefined;
}

const UNAVAILABLE_LOG_INTERVAL_MS = 60_000;

const UNAVAILABLE_REASONS = new Set([
  "jwk-remote-failed-to-load",
  "jwk-failed-to-resolve",
  "jwk-remote-invalid",
  "jwk-remote-missing",
]);

function reasonOf(e: unknown): string | undefined {
  if (typeof e === "object" && e !== null && "reason" in e && typeof e.reason === "string") return e.reason;
  return undefined;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null;
}

function emailOf(claims: Record<string, unknown>): string | null {
  return str(claims.email) ?? str(claims.primary_email_address) ?? str(claims.email_address);
}

type Verdict = { claims: Record<string, unknown> } | { rejected: string } | { unavailable: string };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function judge(result: unknown): Verdict {
  if (!isRecord(result)) return { rejected: "malformed-result" };
  const errors = result.errors;
  if (Array.isArray(errors) && errors.length > 0) {
    const reason = reasonOf(errors[0]);
    if (reason === undefined || UNAVAILABLE_REASONS.has(reason)) return { unavailable: reason ?? "network" };
    return { rejected: reason };
  }
  if (isRecord(result.data) && !("sub" in result)) return { claims: result.data };
  return { claims: result };
}

export function createClerkAuthenticator(opts: ClerkAuthOptions): Authenticator {
  const verify = opts.verify ?? clerkVerifyToken;
  const logger = opts.logger;
  const now = opts.now ?? Date.now;
  const lookupUser = opts.lookupUser ?? (opts.secretKey ? clerkLookup(opts.secretKey) : undefined);
  const facts = new Map<string, { value: ClerkUserFacts; expires: number }>();
  const inflight = new Map<string, Promise<ClerkUserFacts | null>>();
  const failedUntil = new Map<string, number>();
  let lastLookupFailLog = Number.NEGATIVE_INFINITY;
  if (!lookupUser) logger.warn("clerk.email_lookup_disabled");

  function userFacts(id: string): Promise<ClerkUserFacts | null> {
    const hit = facts.get(id);
    if (hit && hit.expires > now()) return Promise.resolve(hit.value);
    if (!lookupUser) return Promise.resolve(null);
    const blocked = failedUntil.get(id);
    if (blocked !== undefined) {
      if (blocked > now()) return Promise.resolve(null);
      failedUntil.delete(id);
    }
    const pending = inflight.get(id);
    if (pending) return pending;
    const p = fetchFacts(lookupUser, id).finally(() => inflight.delete(id));
    inflight.set(id, p);
    return p;
  }

  async function fetchFacts(
    lookup: (id: string) => Promise<ClerkUserFacts>,
    id: string,
  ): Promise<ClerkUserFacts | null> {
    try {
      const value = await lookup(id);
      facts.delete(id);
      if (facts.size >= MAX_CACHED_USERS) {
        const oldest = facts.keys().next().value;
        if (oldest !== undefined) facts.delete(oldest);
      }
      facts.set(id, {
        value,
        expires: now() + (value.emailVerified ? VERIFIED_CACHE_TTL_MS : UNVERIFIED_CACHE_TTL_MS),
      });
      return value;
    } catch (e) {
      const t = now();
      if (failedUntil.size >= MAX_CACHED_USERS) {
        const oldest = failedUntil.keys().next().value;
        if (oldest !== undefined) failedUntil.delete(oldest);
      }
      failedUntil.set(id, t + LOOKUP_FAILURE_BACKOFF_MS);
      if (t - lastLookupFailLog >= UNAVAILABLE_LOG_INTERVAL_MS) {
        lastLookupFailLog = t;
        logger.warn("Clerk user lookup failed", { error: e instanceof Error ? e.name : "unknown" });
      }
      return null;
    }
  }

  let lastReasonlessLog = Number.NEGATIVE_INFINITY;
  const unavailable = (reason: string): AuthUnavailableError => {
    if (reason !== "network") {
      logger.warn("Auth verifier unavailable", { reason });
    } else {
      const now = Date.now();
      if (now - lastReasonlessLog >= UNAVAILABLE_LOG_INTERVAL_MS) {
        lastReasonlessLog = now;
        logger.warn("Auth verifier unavailable", { reason });
      }
    }
    return new AuthUnavailableError();
  };
  return {
    async verify(req): Promise<AuthUser | null> {
      const token = extractToken(req);
      if (!token) return null;
      let verdict: Verdict;
      try {
        verdict = judge(
          await verify(token, {
            secretKey: opts.secretKey,
            jwtKey: opts.jwtKey,
            authorizedParties: opts.authorizedParties.length > 0 ? opts.authorizedParties : undefined,
          }),
        );
      } catch (e) {
        const reason = reasonOf(e);
        verdict =
          reason === undefined || UNAVAILABLE_REASONS.has(reason)
            ? { unavailable: reason ?? "network" }
            : { rejected: reason };
      }
      if ("unavailable" in verdict) throw unavailable(verdict.unavailable);
      if ("rejected" in verdict) {
        logger.info("Auth token rejected", { reason: verdict.rejected });
        return null;
      }
      const id = str(verdict.claims.sub);
      if (!id) return null;
      const email = emailOf(verdict.claims);
      const claimed = verifiedClaim(verdict.claims);
      if (claimed !== undefined && email !== null) return { id, email, emailVerified: claimed };
      if (req.method !== undefined && SAFE_METHODS.has(req.method.toUpperCase())) {
        return { id, email, emailVerified: null };
      }
      const looked = await userFacts(id);
      if (!looked) return { id, email, emailVerified: null };
      return { id, email: email ?? looked.email, emailVerified: looked.emailVerified };
    },
  };
}
