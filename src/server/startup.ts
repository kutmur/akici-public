import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { ConfigError } from "../core/errors";
import {
  loadAppConfig,
  loadAuthConfig,
  loadCorsConfig,
  loadModerationConfig,
  loadServerConfig,
  loadSseConfig,
  loadStorageConfig,
  resolveTurnstileFailOpen,
} from "./config";
import type { Container } from "./container";
import { PgliteLockedError } from "./db/client";
import type { AppDeps } from "./http/app";
import { ORIGIN_SECRET_MIN_LENGTH } from "./http/origin-secret";
import { VOICE_STAGING_DIR } from "./voice/paths";
import { analyticsEnabled, publicObservability, sentryIngestOrigin } from "./observability/settings";

export type ServerOptions = Omit<AppDeps, "getContainer" | "logger">;

export interface ServerPlan {
  options: ServerOptions;
  production: boolean;
  fakeVendors: boolean;
  port: number;
  dataDir: string;
  staticDir: string;
  staticPresent: boolean;
}

const DEFAULT_STATIC_DIR = "dist/client";

export function isHostedEnvironment(env: NodeJS.ProcessEnv): boolean {
  return Boolean(env.DYNO?.trim() || env.HEROKU_APP_NAME?.trim());
}

export function assertProductionWhenHosted(env: NodeJS.ProcessEnv): void {
  if (isHostedEnvironment(env) && env.NODE_ENV !== "production") {
    throw new ConfigError("This looks like a hosted environment but NODE_ENV is not production. Refusing to start.");
  }
}

const truthy = (v: string | undefined): boolean => ["1", "true", "yes", "on"].includes((v ?? "").trim().toLowerCase());

const set = (v: string | undefined): boolean => Boolean(v?.trim());

function parsedUrl(raw: string | undefined): URL | undefined {
  if (!set(raw)) return undefined;
  try {
    return new URL((raw ?? "").trim());
  } catch {
    return undefined;
  }
}

const isLoopback = (host: string): boolean => host === "localhost" || host === "127.0.0.1" || host === "[::1]";

function turnstileFailClosed(env: NodeJS.ProcessEnv): boolean {
  if (truthy(env.DISABLE_TURNSTILE)) return true;
  try {
    return !resolveTurnstileFailOpen(env);
  } catch {
    return true;
  }
}

function moderationState(env: NodeJS.ProcessEnv): { disabled: boolean } | { error: string } {
  try {
    return { disabled: !loadModerationConfig(env).enabled };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

function ogImageOf(env: NodeJS.ProcessEnv, production: boolean): string | undefined {
  const url = parsedUrl(env.OG_IMAGE_URL);
  if (!url) {
    if (set(env.OG_IMAGE_URL)) throw new ConfigError("OG_IMAGE_URL must be an absolute https URL.");
    return undefined;
  }
  const localHttp = !production && url.protocol === "http:" && isLoopback(url.hostname);
  if (url.protocol !== "https:" && !localHttp) throw new ConfigError("OG_IMAGE_URL must be an absolute https URL.");
  return url.toString();
}

export interface ProductionConfigReport {
  problems: string[];
  warnings: string[];
}

export function checkProductionConfig(env: NodeJS.ProcessEnv): ProductionConfigReport {
  const problems: string[] = [];
  const warnings: string[] = [];
  if (env.NODE_ENV !== "production") return { problems, warnings };
  const hosted = isHostedEnvironment(env);
  const mode = env.AUTH_MODE?.trim().toLowerCase();
  const fakeVendors = truthy(env.FAKE_VENDORS);
  const fake = mode === "fake" || (mode !== "clerk" && fakeVendors);
  const allowFake = truthy(env.ALLOW_FAKE_AUTH);
  if (hosted && (fakeVendors || allowFake || mode === "fake")) {
    problems.push("FAKE_VENDORS, AUTH_MODE=fake and ALLOW_FAKE_AUTH must not be set on a hosted environment");
  }
  if (!hosted && fake && allowFake) return { problems, warnings };

  const base = parsedUrl(env.PUBLIC_BASE_URL);
  if (!base) problems.push("PUBLIC_BASE_URL (an absolute URL)");
  else if (base.protocol !== "https:" && !(!hosted && base.protocol === "http:" && isLoopback(base.hostname))) {
    problems.push("PUBLIC_BASE_URL (must be https)");
  }

  if (!set(env.CLERK_SECRET_KEY)) problems.push("CLERK_SECRET_KEY");
  const pub = env.CLERK_PUBLISHABLE_KEY || env.VITE_CLERK_PUBLISHABLE_KEY || env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
  if (!set(pub)) problems.push("CLERK_PUBLISHABLE_KEY");
  if (!set(env.CLERK_AUTHORIZED_PARTIES) && !base)
    problems.push("CLERK_AUTHORIZED_PARTIES (or a valid PUBLIC_BASE_URL)");

  if (truthy(env.DISABLE_TURNSTILE)) problems.push("DISABLE_TURNSTILE (must not be set in production)");
  else {
    if (!set(env.TURNSTILE_SECRET_KEY)) problems.push("TURNSTILE_SECRET_KEY");
    if (!set(env.TURNSTILE_SITE_KEY) && !set(env.VITE_TURNSTILE_SITE_KEY)) problems.push("TURNSTILE_SITE_KEY");
  }

  if (!set(env.DATABASE_URL)) problems.push("DATABASE_URL");
  if (hosted && env.DATABASE_SSL?.trim().toLowerCase() === "false") {
    problems.push("DATABASE_SSL (must not be false when hosted)");
  }

  if (hosted) {
    if (env.STORAGE_DRIVER?.trim() !== "r2") problems.push("STORAGE_DRIVER (must be r2 when hosted)");
    for (const name of [
      "R2_ACCOUNT_ID",
      "R2_ACCESS_KEY_ID",
      "R2_SECRET_ACCESS_KEY",
      "R2_PUBLIC_BUCKET",
      "R2_PRIVATE_BUCKET",
      "CDN_BASE_URL",
    ]) {
      if (!set(env[name])) problems.push(name);
    }
    if (set(env.ALLOW_EPHEMERAL)) problems.push("ALLOW_EPHEMERAL (must not be set when hosted)");
    if (!set(env.ORIGIN_SECRET)) problems.push("ORIGIN_SECRET (must be set when hosted)");
    if (env.TRUST_PROXY?.trim() !== "1") problems.push("TRUST_PROXY (must be 1 when hosted)");
    if (set(env.CLOUDFLARE_ONLY) && env.CLOUDFLARE_ONLY?.trim() !== "1") {
      problems.push("CLOUDFLARE_ONLY (must be 1 or unset)");
    }
    if (!set(env.TRUST_PROXY_HOPS)) problems.push("TRUST_PROXY_HOPS (must be set explicitly when hosted)");
    else if (Number(env.TRUST_PROXY_HOPS?.trim()) >= 2 && env.CLOUDFLARE_ONLY?.trim() !== "1") {
      problems.push(
        "CLOUDFLARE_ONLY (must be 1 when TRUST_PROXY_HOPS is 2 or more, otherwise clients can forge their IP)",
      );
    }
  }

  const moderation = moderationState(env);
  if ("error" in moderation) problems.push(moderation.error);
  else if (moderation.disabled) {
    if (hosted) problems.push("MODERATION_ENABLED (must not be off when hosted)");
    else warnings.push("MODERATION_ENABLED is off: generated content is published without a moderation check");
  }

  if (set(env.API_PUBLIC_ORIGIN) && parsedUrl(env.API_PUBLIC_ORIGIN)?.protocol !== "https:") {
    problems.push("API_PUBLIC_ORIGIN (must be an https origin)");
  }

  if (set(env.ORIGIN_SECRET) && (env.ORIGIN_SECRET?.trim().length ?? 0) < ORIGIN_SECRET_MIN_LENGTH) {
    problems.push(`ORIGIN_SECRET (must be at least ${ORIGIN_SECRET_MIN_LENGTH} characters)`);
  }

  if (set(env.OG_IMAGE_URL) && parsedUrl(env.OG_IMAGE_URL)?.protocol !== "https:") {
    problems.push("OG_IMAGE_URL (must be an absolute https URL)");
  }

  if (!turnstileFailClosed(env)) {
    warnings.push(
      "TURNSTILE_FAIL_OPEN is true: a Cloudflare Turnstile outage lets requests through without the human check",
    );
  }

  if (!set(env.ADMIN_USER_IDS)) warnings.push("ADMIN_USER_IDS is empty: nobody can use admin endpoints");
  return { problems, warnings };
}

export function assertProductionConfig(env: NodeJS.ProcessEnv, warn?: (message: string) => void): void {
  const { problems, warnings } = checkProductionConfig(env);
  if (problems.length > 0) {
    throw new ConfigError(`Invalid production configuration. Fix these environment variables: ${problems.join("; ")}.`);
  }
  for (const w of warnings) warn?.(w);
}

export function buildServerPlan(env: NodeJS.ProcessEnv): ServerPlan {
  const server = loadServerConfig(env);
  const storage = loadStorageConfig(env);
  const cors = loadCorsConfig(env);
  const production = server.nodeEnv === "production";
  const dataDir = resolve(server.dataDir);
  const staticDir = resolve(env.STATIC_DIR || DEFAULT_STATIC_DIR);
  const staticPresent = existsSync(staticDir);
  const legacyVoice = resolve(VOICE_STAGING_DIR);
  return {
    production,
    fakeVendors: loadAppConfig(env).fakeVendors,
    port: server.port,
    dataDir,
    staticDir,
    staticPresent,
    options: {
      publicBaseUrl: server.publicBaseUrl,
      sse: loadSseConfig(env),
      csp: {
        apiOrigin: cors.apiPublicOrigin,
        clerkHost: loadAuthConfig(env).clerkFrontendApi,
        cdnBaseUrl: storage.driver === "r2" ? storage.cdnBaseUrl : undefined,
        sentryOrigin: sentryIngestOrigin(env.SENTRY_BROWSER_DSN),
        simpleAnalytics: analyticsEnabled(env),
      },
      publicConfig: publicObservability(env),
      ogImageUrl: ogImageOf(env, production),
      originSecret: set(env.ORIGIN_SECRET) ? env.ORIGIN_SECRET?.trim() : undefined,
      cloudflareOnly: env.CLOUDFLARE_ONLY?.trim() === "1",
      corsAllowedOrigins: cors.allowedOrigins,
      staticDir: staticPresent ? staticDir : undefined,
      localFiles: storage.driver === "local" ? { dir: resolve(storage.dir, "public"), prefix: "/files" } : undefined,
      legacyVoiceDir: !production && existsSync(legacyVoice) ? legacyVoice : undefined,
    },
  };
}

const LOCK_RETRY_MS = 250;
const LOCK_WAIT_MS = 20_000;

export interface OpenTiming {
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  waitMs?: number;
  retryMs?: number;
}

export async function openContainer(
  open: () => Promise<Container>,
  wait: boolean,
  timing: OpenTiming = {},
): Promise<Container> {
  const now = timing.now ?? Date.now;
  const sleep = timing.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const deadline = now() + (timing.waitMs ?? LOCK_WAIT_MS);
  for (;;) {
    try {
      return await open();
    } catch (e) {
      if (!wait || !(e instanceof PgliteLockedError) || now() >= deadline) throw e;
      await sleep(timing.retryMs ?? LOCK_RETRY_MS);
    }
  }
}
