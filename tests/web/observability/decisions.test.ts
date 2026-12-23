import { describe, expect, it } from "vitest";
import {
  ANALYTICS_SCRIPT_SRC,
  injectAnalytics,
  isAdminPath,
  parseSentrySettings,
  shouldInjectAnalytics,
} from "../../../src/web/observability";

const base = { clerkPublishableKey: null, fakeAuth: true };

describe("parseSentrySettings", () => {
  it("returns null without sentry config", () => {
    expect(parseSentrySettings(base)).toBeNull();
    expect(parseSentrySettings({ ...base, sentry: null })).toBeNull();
    expect(parseSentrySettings({ ...base, sentry: { dsn: "" } })).toBeNull();
    expect(parseSentrySettings(null)).toBeNull();
  });

  it("parses a complete config", () => {
    expect(parseSentrySettings({ sentry: { dsn: "https://k@o.test/1", environment: "prod", release: "r1" } })).toEqual({
      dsn: "https://k@o.test/1",
      environment: "prod",
      release: "r1",
    });
  });
});

describe("shouldInjectAnalytics", () => {
  it("is off without the flag", () => {
    expect(shouldInjectAnalytics(base, "/", false)).toBe(false);
    expect(shouldInjectAnalytics({ analytics: false }, "/", false)).toBe(false);
  });

  it("is on for normal pages only", () => {
    expect(shouldInjectAnalytics({ analytics: true }, "/", false)).toBe(true);
    expect(shouldInjectAnalytics({ analytics: true }, "/admin", false)).toBe(false);
    expect(shouldInjectAnalytics({ analytics: true }, "/admin/users", false)).toBe(false);
    expect(shouldInjectAnalytics({ analytics: true }, "/", true)).toBe(false);
  });

  it("detects admin paths", () => {
    expect(isAdminPath("/administrator")).toBe(false);
    expect(isAdminPath("/admin")).toBe(true);
  });
});

function fakeDoc() {
  const appended: { async: boolean; src: string }[] = [];
  return {
    appended,
    querySelector: (sel: string) => (appended.some((a) => sel.includes(a.src)) ? {} : null),
    createElement: (_tag: "script") => {
      const node = {
        async: false,
        src: "",
        attrs: {} as Record<string, string>,
        setAttribute(name: string, value: string) {
          node.attrs[name] = value;
        },
      };
      return node;
    },
    head: { appendChild: (n: never) => appended.push(n as never) },
  };
}

describe("injectAnalytics", () => {
  it("appends one async external script once", () => {
    const doc = fakeDoc();
    expect(injectAnalytics(doc)).toBe(true);
    expect(injectAnalytics(doc)).toBe(false);
    expect(doc.appended).toHaveLength(1);
    expect(doc.appended[0]).toMatchObject({ async: true, src: ANALYTICS_SCRIPT_SRC });
    expect(doc.appended[0]).toMatchObject({ attrs: { "data-ignore-pages": "/admin,/admin/*" } });
  });
});
