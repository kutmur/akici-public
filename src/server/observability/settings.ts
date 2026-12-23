type Env = Readonly<Record<string, string | undefined>>;

export interface SentryServerSettings {
  dsn: string;
  environment: string;
  release: string | undefined;
  tracesSampleRate: number;
}

export interface BrowserSentrySettings {
  dsn: string;
  environment: string;
  release: string;
}

export interface PublicObservability {
  sentry: BrowserSentrySettings | null;
  analytics: boolean;
}

const clean = (v: string | undefined): string | undefined => {
  const t = v?.trim();
  return t ? t : undefined;
};

function environmentOf(env: Env): string {
  return clean(env.SENTRY_ENVIRONMENT) ?? clean(env.NODE_ENV) ?? "production";
}

function releaseOf(env: Env): string | undefined {
  return clean(env.APP_VERSION) ?? clean(env.HEROKU_SLUG_COMMIT);
}

export function tracesSampleRateOf(env: Env): number {
  const raw = clean(env.SENTRY_TRACES_SAMPLE_RATE);
  if (raw === undefined) return 0;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 && n <= 1 ? n : 0;
}

export function sentryServerSettings(env: Env): SentryServerSettings | null {
  const dsn = clean(env.SENTRY_DSN);
  if (!dsn) return null;
  return { dsn, environment: environmentOf(env), release: releaseOf(env), tracesSampleRate: tracesSampleRateOf(env) };
}

export function sentryIngestOrigin(dsn: string | undefined): string | undefined {
  const raw = clean(dsn);
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

export function analyticsEnabled(env: Env): boolean {
  return clean(env.VITE_SIMPLE_ANALYTICS) === "1";
}

export function publicObservability(env: Env): PublicObservability {
  const dsn = clean(env.SENTRY_BROWSER_DSN);
  const usable = dsn !== undefined && sentryIngestOrigin(dsn) !== undefined;
  return {
    sentry: usable ? { dsn, environment: environmentOf(env), release: releaseOf(env) ?? "" } : null,
    analytics: analyticsEnabled(env),
  };
}
