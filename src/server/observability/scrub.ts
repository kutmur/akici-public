import type { Breadcrumb, Event } from "@sentry/node";
import { redactDeep } from "../redact";

const HTTP_CATEGORIES = new Set(["http", "fetch", "xhr"]);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function stripQuery(url: string): string {
  const cut = url.search(/[?#]/);
  return cut === -1 ? url : url.slice(0, cut);
}

export function scrubEvent<T extends Event>(event: T): T | null {
  const clean = redactDeep(event);
  if (!isRecord(clean)) return null;
  const request = clean.request;
  if (isRecord(request)) {
    delete request.headers;
    delete request.cookies;
    delete request.data;
    delete request.query_string;
    if (typeof request.url === "string") request.url = stripQuery(request.url);
  }
  const user = clean.user;
  if (isRecord(user)) delete user.ip_address;
  scrubSpans(clean.spans);
  const contexts = clean.contexts;
  if (isRecord(contexts) && isRecord(contexts.trace) && isRecord(contexts.trace.data)) {
    scrubUrlData(contexts.trace.data);
  }
  const crumbs = clean.breadcrumbs;
  if (Array.isArray(crumbs)) {
    clean.breadcrumbs = crumbs.map((b: unknown) => (isRecord(b) ? scrubCrumbRecord(b) : b));
  }
  return clean as T;
}

function scrubUrlData(data: Record<string, unknown>): void {
  for (const key of ["url", "http.url", "url.full"]) {
    if (typeof data[key] === "string") data[key] = stripQuery(data[key]);
  }
  delete data.query;
  delete data["http.query"];
  delete data["url.query"];
}

function scrubCrumbRecord(crumb: Record<string, unknown>): Record<string, unknown> {
  const data = crumb.data;
  if (typeof crumb.category === "string" && HTTP_CATEGORIES.has(crumb.category) && isRecord(data)) {
    scrubUrlData(data);
  }
  return crumb;
}

function scrubSpans(spans: unknown): void {
  if (!Array.isArray(spans)) return;
  for (const span of spans) {
    if (isRecord(span) && isRecord(span.data)) scrubUrlData(span.data);
  }
}

export function scrubBreadcrumb(crumb: Breadcrumb): Breadcrumb | null {
  const clean = redactDeep(crumb);
  if (!isRecord(clean)) return null;
  return scrubCrumbRecord(clean) as Breadcrumb;
}
