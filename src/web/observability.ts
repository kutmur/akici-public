import { scrubBreadcrumb, scrubEvent } from "./observability-scrub";

export const ANALYTICS_SCRIPT_SRC = "https://scripts.simpleanalyticscdn.com/latest.js";

export interface SentrySettings {
  dsn: string;
  environment: string;
  release: string;
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : null;
}

export function parseSentrySettings(config: unknown): SentrySettings | null {
  const raw = asRecord(asRecord(config)?.["sentry"]);
  if (!raw) return null;
  const { dsn, environment, release } = raw;
  if (typeof dsn !== "string" || dsn === "") return null;
  return {
    dsn,
    environment: typeof environment === "string" ? environment : "production",
    release: typeof release === "string" ? release : "",
  };
}

export function isAdminPath(pathname: string): boolean {
  return pathname === "/admin" || pathname.startsWith("/admin/");
}

export function shouldInjectAnalytics(config: unknown, pathname: string, framed: boolean): boolean {
  if (asRecord(config)?.["analytics"] !== true) return false;
  if (framed) return false;
  return !isAdminPath(pathname);
}

export const ANALYTICS_IGNORE_PAGES = "/admin,/admin/*";

export interface ScriptHost {
  querySelector(selector: string): unknown;
  createElement(tag: "script"): { async: boolean; src: string; setAttribute(name: string, value: string): void };
  head: { appendChild(node: never): unknown };
}

export function injectAnalytics(doc: ScriptHost): boolean {
  if (doc.querySelector(`script[src="${ANALYTICS_SCRIPT_SRC}"]`)) return false;
  const s = doc.createElement("script");
  s.async = true;
  s.src = ANALYTICS_SCRIPT_SRC;
  s.setAttribute("data-ignore-pages", ANALYTICS_IGNORE_PAGES);
  doc.head.appendChild(s as never);
  return true;
}

type ReactReporter = (error: unknown, info: { componentStack?: string | null }) => void;

let reporter: ReactReporter | null = null;

export function reportReactError(error: unknown, info: { componentStack?: string | null }): void {
  reporter?.(error, info);
}

let started = false;

async function initSentry(settings: SentrySettings): Promise<void> {
  const Sentry = await import("@sentry/react");
  Sentry.init({
    dsn: settings.dsn,
    environment: settings.environment,
    release: settings.release === "" ? undefined : settings.release,
    tracesSampleRate: 0,
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
    },
    beforeSend: (event) => scrubEvent(event),
    beforeBreadcrumb: (crumb) => scrubBreadcrumb(crumb),
  });
  const handler = Sentry.reactErrorHandler();
  reporter = (error, info) => handler(error, { componentStack: info.componentStack ?? undefined });
}

export function initObservability(config: unknown, win: Window = window): void {
  if (started) return;
  started = true;
  const framed = win.self !== win.top;
  if (shouldInjectAnalytics(config, win.location.pathname, framed)) injectAnalytics(win.document);
  const settings = parseSentrySettings(config);
  if (settings && !framed) {
    initSentry(settings).catch(() => {
      reporter = null;
    });
  }
}
