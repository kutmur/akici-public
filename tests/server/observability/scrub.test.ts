import type { Breadcrumb, Event } from "@sentry/node";
import { describe, expect, it } from "vitest";
import { scrubBreadcrumb, scrubEvent } from "../../../src/server/observability/scrub";
import {
  analyticsEnabled,
  publicObservability,
  sentryIngestOrigin,
  sentryServerSettings,
} from "../../../src/server/observability/settings";

describe("scrubEvent spans and trace context", () => {
  it("strips query strings from span data and the trace context", () => {
    const out = scrubEvent({
      spans: [
        {
          span_id: "a",
          trace_id: "b",
          start_timestamp: 1,
          data: {
            "url.full": "https://a.example/p?token=1#h",
            "http.url": "https://a.example/q?x=2",
            url: "https://a.example/r?y=3",
            "url.query": "token=1",
            "http.query": "x=2",
            query: "y=3",
            "http.method": "GET",
          },
        },
      ],
      contexts: {
        trace: {
          span_id: "a",
          trace_id: "b",
          data: { "url.full": "https://a.example/p?k=secret", "http.query": "k=secret", "http.method": "GET" },
        },
      },
    } as unknown as Event);
    expect(out?.spans?.[0]?.data).toEqual({
      "url.full": "https://a.example/p",
      "http.url": "https://a.example/q",
      url: "https://a.example/r",
      "http.method": "GET",
    });
    expect(out?.contexts?.trace?.data).toEqual({ "url.full": "https://a.example/p", "http.method": "GET" });
  });

  it("redacts secrets inside span data", () => {
    const out = scrubEvent({
      spans: [{ span_id: "a", trace_id: "b", start_timestamp: 1, data: { apiKey: "zzz" } }],
    } as unknown as Event);
    expect(out?.spans?.[0]?.data).toEqual({ apiKey: "[redacted]" });
  });
});

describe("scrubEvent", () => {
  it("removes request and user details and redacts secrets", () => {
    const event: Event = {
      message: "failed with key=abc123secret",
      request: {
        url: "https://x.example/api/jobs?token=1",
        headers: { cookie: "a=b" },
        cookies: { a: "b" },
        data: "body",
        query_string: "token=1",
        method: "POST",
      },
      user: { id: "u1", ip_address: "1.2.3.4" },
      extra: { apiKey: "zzz" },
    };
    const out = scrubEvent(event);
    expect(out?.request).toEqual({ url: "https://x.example/api/jobs", method: "POST" });
    expect(out?.user).toEqual({ id: "u1" });
    expect(out?.message).not.toContain("abc123secret");
    expect(out?.extra).toEqual({ apiKey: "[redacted]" });
  });

  it("strips query strings from http breadcrumbs inside events", () => {
    const out = scrubEvent({ breadcrumbs: [{ category: "fetch", data: { url: "https://a.example/p?q=1#h" } }] });
    expect(out?.breadcrumbs?.[0]?.data?.url).toBe("https://a.example/p");
  });
});

describe("scrubBreadcrumb", () => {
  it("strips queries for http and fetch only", () => {
    const http: Breadcrumb = { category: "http", data: { url: "https://a.example/p?q=1", query: "q=1" } };
    expect(scrubBreadcrumb(http)?.data).toEqual({ url: "https://a.example/p" });
    const other: Breadcrumb = { category: "console", data: { url: "x?y" } };
    expect(scrubBreadcrumb(other)?.data).toEqual({ url: "x?y" });
  });
});

describe("settings", () => {
  it("is off without a DSN", () => {
    expect(sentryServerSettings({})).toBeNull();
    expect(sentryServerSettings({ SENTRY_DSN: "  " })).toBeNull();
  });

  it("derives environment, release and sample rate", () => {
    const s = sentryServerSettings({ SENTRY_DSN: "https://k@o1.ingest.sentry.io/2", NODE_ENV: "production" });
    expect(s).toEqual({
      dsn: "https://k@o1.ingest.sentry.io/2",
      environment: "production",
      release: undefined,
      tracesSampleRate: 0,
    });
    const t = sentryServerSettings({
      SENTRY_DSN: "https://k@o1.ingest.sentry.io/2",
      SENTRY_ENVIRONMENT: "staging",
      NODE_ENV: "production",
      APP_VERSION: "1.2.3",
      HEROKU_SLUG_COMMIT: "abc",
      SENTRY_TRACES_SAMPLE_RATE: "0.25",
    });
    expect(t).toMatchObject({ environment: "staging", release: "1.2.3", tracesSampleRate: 0.25 });
    expect(sentryServerSettings({ SENTRY_DSN: "https://k@h/1", HEROKU_SLUG_COMMIT: "abc" })?.release).toBe("abc");
    expect(
      sentryServerSettings({ SENTRY_DSN: "https://k@h/1", SENTRY_TRACES_SAMPLE_RATE: "7" })?.tracesSampleRate,
    ).toBe(0);
  });

  it("derives the ingest origin only from a usable https dsn", () => {
    expect(sentryIngestOrigin("https://pub@o1.ingest.sentry.io/5")).toBe("https://o1.ingest.sentry.io");
    expect(sentryIngestOrigin("http://pub@o1.ingest.sentry.io/5")).toBeUndefined();
    expect(sentryIngestOrigin("nonsense")).toBeUndefined();
    expect(sentryIngestOrigin(undefined)).toBeUndefined();
  });

  it("builds the public config", () => {
    expect(publicObservability({})).toEqual({ sentry: null, analytics: false });
    expect(
      publicObservability({
        SENTRY_BROWSER_DSN: "https://pub@o1.ingest.sentry.io/5",
        NODE_ENV: "production",
        HEROKU_SLUG_COMMIT: "c0ffee",
        VITE_SIMPLE_ANALYTICS: "1",
      }),
    ).toEqual({
      sentry: { dsn: "https://pub@o1.ingest.sentry.io/5", environment: "production", release: "c0ffee" },
      analytics: true,
    });
    expect(analyticsEnabled({ VITE_SIMPLE_ANALYTICS: "true" })).toBe(false);
  });
});
