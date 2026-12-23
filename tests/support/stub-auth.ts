import type { Job } from "../../src/core/ports";
import type { StoredJob } from "../../src/core/ports/job-store";
import type { UserRecord, UserStore } from "../../src/core/ports/users";
import { createFakeAuthenticator } from "../../src/server/auth/fake";
import type { Container } from "../../src/server/container";
import type { InMemoryJobRepository } from "../../src/server/jobs/repository";

export function stubAuth(
  opts: { signedIn?: boolean } = {},
): Pick<Container, "authenticator" | "users" | "auth"> &
  Partial<Pick<Container, "rateLimiters" | "moderator" | "moderationFailClosed" | "intent">> {
  const auth = { adminUserIds: [], termsVersion: "v1" } as unknown as Container["auth"];
  if (!opts.signedIn) {
    return {
      authenticator: { verify: async () => null },
      users: {} as UserStore,
      auth,
    };
  }
  const users = {
    upsertFromAuth: async (u): Promise<UserRecord> => ({
      id: u.id,
      email: u.email,
      role: "user",
      bannedAt: null,
      acceptedTermsVersion: "v1",
      acceptedTermsAt: null,
      createdAt: "2026-01-01T00:00:00Z",
    }),
  } as UserStore;
  const open = { hit: () => ({ allowed: true, retryAfterSec: 0 }) };
  return {
    authenticator: createFakeAuthenticator(),
    users,
    auth,
    rateLimiters: {
      perMin: open,
      perHour: open,
      jobsPerUser: open,
      report: open,
      feedback: open,
      cacheVoice: open,
      gallery: open,
    },
    moderator: { check: async () => ({ status: "passed" }) },
    moderationFailClosed: false,
    intent: { decide: async () => ({ mode: "educational", prob: 1, model: "stub", ms: 0, costCr: 0 }) },
  };
}

export function stubJobStore(
  repository: InMemoryJobRepository,
  ownerId: string | null = null,
): { get(id: string): Promise<StoredJob | null> } {
  return {
    get: async (id) => {
      const job: Job | undefined = repository.get(id);
      return job
        ? {
            ...job,
            quotaKind: "system",
            ownerId,
            slug: "s",
            visibility: "public",
            voice: "ece",
            moderationStatus: "pending",
            deletedAt: null,
            cacheSourceJobId: null,
            hasUploads: false,
            promptVersion: "v1",
          }
        : null;
    },
  };
}
