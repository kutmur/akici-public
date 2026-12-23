import { describe, expect, it } from "vitest";
import { maskSecrets, scrubBreadcrumb, scrubEvent, scrubString } from "../../../src/web/observability-scrub";

describe("scrubString", () => {
  it("masks api keys, sk tokens and bearer values", () => {
    const key = "AIza" + "a".repeat(30);
    const out = scrubString(`k=${key} sk-${"b".repeat(24)} Bearer abc.def-ghi`);
    expect(out).not.toContain(key);
    expect(out).not.toContain("sk-bbbb");
    expect(out).not.toContain("abc.def");
    expect(out).toContain("[redacted]");
  });

  it("masks named header and cookie values", () => {
    const out = maskSecrets("x-turnstile-token=SECRET2; __session=SECRET3");
    expect(out).not.toMatch(/SECRET/);
    expect(out).toContain("x-turnstile-token");
    expect(out).toContain("__session");
  });

  it("strips query strings and fragments from urls", () => {
    expect(scrubString("https://a.test/p?x=1#h")).toBe("https://a.test/p");
    expect(scrubString("/anlatim/abc?token=1")).toBe("/anlatim/abc");
    expect(scrubString("failed at https://a.test/p?x=1 now")).toBe("failed at https://a.test/p now");
  });
});

describe("scrubEvent", () => {
  it("drops request headers, cookies, data, query and user ip", () => {
    const out = scrubEvent({
      request: {
        url: "https://a.test/x?y=1#z",
        headers: { "x-turnstile-token": "k" },
        cookies: { a: "b" },
        data: "body",
        query_string: "y=1",
        method: "GET",
      },
      user: { ip_address: "1.2.3.4", id: "u" },
      message: `oops ${"AIza" + "c".repeat(25)}`,
    });
    expect(out.request).toEqual({ url: "https://a.test/x", method: "GET" });
    expect(out.user).toEqual({ id: "u" });
    expect(out.message).toBe("oops [redacted]");
  });

  it("does not mutate the input", () => {
    const input = { request: { headers: { a: "b" }, url: "/x?y=1" } };
    scrubEvent(input);
    expect(input.request.headers).toEqual({ a: "b" });
    expect(input.request.url).toBe("/x?y=1");
  });
});

describe("scrubBreadcrumb", () => {
  it("drops bodies and strips urls from fetch breadcrumbs", () => {
    const out = scrubBreadcrumb({
      category: "fetch",
      data: { url: "https://a.test/api?k=1", body: "secret", response_body: "r", status_code: 200 },
    });
    expect(out.data).toEqual({ url: "https://a.test/api", status_code: 200 });
  });
});
