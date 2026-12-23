import { PROMPT_VERSION, promptHash } from "../../../src/core/prompt-hash";
import type { StoredJob, StoredVoice, Visibility, ModerationStatus } from "../../../src/core/ports/job-store";
import { systemClock } from "../../../src/server/adapters/clock";
import { createMemoryRateLimiter } from "../../../src/server/abuse/rate-limit";
import type { Container, ContainerOverrides } from "../../../src/server/container";
import { newJobId } from "../../../src/server/jobs/repository";
import { eq } from "drizzle-orm";
import { users } from "../../../src/server/db/schema";
import { TEST_USER, type Booted, type Rig } from "../phase3/support";

export { PROMPT_VERSION, promptHash };

const clock = systemClock;

export function setLimiter(c: Container, name: "report" | "cacheVoice" | "gallery" | "feedback", limit: number): void {
  Object.assign(c.rateLimiters, { [name]: createMemoryRateLimiter({ limit, windowMs: 3_600_000, clock, sweepMs: 0 }) });
}

export async function boot5(
  rig: Rig,
  env: Record<string, string> = {},
  overrides: ContainerOverrides = {},
): Promise<Booted> {
  const b = await rig.boot({ AKICI_PROMPT_CACHE: "1", ...env }, overrides);
  return b;
}

export async function signUp(b: Booted, id: string): Promise<Record<string, string>> {
  await b.c.users.upsertFromAuth({ id, email: `${id}@fake.local` });
  await b.c.users.acceptTerms(id, b.c.auth.termsVersion);
  return { authorization: `Bearer fake:${id}` };
}

export interface SeedOpts {
  prompt?: string;
  language?: "tr" | "en";
  owner?: string;
  voice?: StoredVoice;
  visibility?: Visibility;
  moderation?: ModerationStatus;
  title?: string;
  createdAt?: number;
  status?: "ready" | "failed" | "queued";
  promptVersion?: string;
  cacheSourceJobId?: string;

  files?: boolean;
}

export async function seed(b: Booted, o: SeedOpts = {}): Promise<StoredJob> {
  const id = newJobId();
  const createdAt = o.createdAt ?? Date.now();
  const status = o.status ?? "ready";
  await b.c.jobStore.insert(
    {
      id,
      input: { prompt: o.prompt ?? `seed prompt ${id}`, language: o.language ?? "tr" },
      status: "queued",
      createdAt,
      updatedAt: createdAt,
    },
    {
      quotaKind: "system",
      ownerId: o.owner ?? TEST_USER,
      moderationStatus: o.moderation ?? "passed",
      visibility: o.visibility ?? "public",
      voice: o.voice ?? "ece",
      promptVersion: o.promptVersion ?? PROMPT_VERSION,
      cacheSourceJobId: o.cacheSourceJobId ?? null,
    },
  );
  if (status !== "queued") {
    await b.c.jobStore.update(id, {
      status,
      title: o.title ?? `Title ${id.slice(-6)}`,
      durationS: 5,
      artifactPrefix: `jobs/${id}`,
      updatedAt: createdAt + 1,
    });
  }
  if (o.files) {
    const put = (name: string, type: string, body: string): Promise<void> =>
      b.c.storage.put(`jobs/${id}/${name}`, new TextEncoder().encode(body), {
        contentType: type,
        visibility: "private",
      });
    await put("explainer.xml", "application/xml", "<explainer/>");
    await put("voice-manifest.json", "application/json", "{}");
  }
  const row = await b.c.jobStore.get(id);
  if (!row) throw new Error("seed failed");
  return row;
}

export const SENTINEL = "ZQX-sentinel-prompt-4471";

export function jsonInit(headers: Record<string, string>, body?: unknown, method = "POST"): RequestInit {
  return {
    method,
    headers: { "content-type": "application/json", ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  };
}

export const TWO_DAYS_MS = 2 * 24 * 60 * 60 * 1000;

export async function backdateUser(rig: Rig, id: string, ageMs: number = TWO_DAYS_MS): Promise<void> {
  await rig.db.db
    .update(users)
    .set({ createdAt: new Date(Date.now() - ageMs) })
    .where(eq(users.id, id));
}

export async function trustedReporter(rig: Rig, b: Booted, id: string): Promise<Record<string, string>> {
  const headers = await signUp(b, id);
  await seed(b, { owner: id, visibility: "unlisted" });
  await backdateUser(rig, id);
  return headers;
}
