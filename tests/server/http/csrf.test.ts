import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { nullLogger } from "../../../src/server/adapters/log";
import { createApp } from "../../../src/server/http/app";
import { makeRig, PROMPT, type Booted, type Rig } from "../phase3/support";

let rig: Rig;
let b: Booted;
beforeEach(async () => {
  rig = await makeRig();
  b = await rig.boot();
});
afterEach(() => rig.cleanup());

const NO_AUTH = { authorization: "", "x-turnstile-token": "fake-ok" };
const BEARER = { authorization: "Bearer fake:tester", "x-turnstile-token": "fake-ok" };
const COOKIE = { authorization: "", cookie: "__session=fake:tester" };
const JSON_HEADERS = { "content-type": "application/json" };

const code = async (res: Response): Promise<string | undefined> =>
  ((await res.json()) as { error?: { code?: string } }).error?.code;

function post(headers: Record<string, string>, url = "/api/jobs"): Promise<Response> {
  return Promise.resolve(
    b.app.request(url, { method: "POST", headers: { ...JSON_HEADERS, ...headers }, body: JSON.stringify(PROMPT) }),
  );
}

describe("CSRF guard", () => {
  it("rejects a cross-site POST that rides on the session cookie", async () => {
    const res = await post({ ...COOKIE, "sec-fetch-site": "cross-site", origin: "https://evil.example" });
    expect(res.status).toBe(403);
    expect(await code(res)).toBe("CSRF_REJECTED");
  });

  it("rejects a cross-site request even when it carries a valid Bearer token", async () => {
    const res = await post({ ...BEARER, "sec-fetch-site": "cross-site" });
    expect(res.status).toBe(403);
    expect(await code(res)).toBe("CSRF_REJECTED");
  });

  it("never lets the cookie authenticate a mutating request (401 even same-origin)", async () => {
    const res = await post({ ...COOKIE, "sec-fetch-site": "same-origin", origin: "http://localhost" });
    expect(res.status).toBe(401);
    expect(await code(res)).toBe("UNAUTHENTICATED");
    const terms = await post(COOKIE, "/api/terms/accept");
    expect(terms.status).toBe(401);
  });

  it("cookie-only cancel is anonymous (uniform 404, job untouched)", async () => {
    const same = { ...COOKIE, "sec-fetch-site": "same-origin", origin: "http://localhost" };
    const made = await post({ ...BEARER, "sec-fetch-site": "same-origin", origin: "http://localhost" });
    expect(made.status).toBe(202);
    const id = ((await made.json()) as { job: { id: string } }).job.id;

    const cancel = await post(same, `/api/jobs/${id}/cancel`);
    expect(cancel.status).toBe(404);
    expect((await b.finish(id)).status).toBe("ready");
  });

  it("accepts a same-origin POST with Bearer", async () => {
    const res = await post({ ...BEARER, "sec-fetch-site": "same-origin", origin: "http://localhost" });
    expect(res.status).toBe(202);
    await b.finish(((await res.json()) as { job: { id: string } }).job.id);
  });

  it("accepts non-browser requests that send neither Origin nor Sec-Fetch-Site", async () => {
    const res = await post(BEARER);
    expect(res.status).toBe(202);
    await b.finish(((await res.json()) as { job: { id: string } }).job.id);
  });

  it("rejects an Origin that is not the request's own origin, on every mutating method", async () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const res = await b.app.request("/api/jobs/00000000-0000-4000-8000-000000000000", {
        method,
        headers: { ...BEARER, origin: "https://evil.example" },
      });
      expect(res.status, method).toBe(403);
      expect(await code(res), method).toBe("CSRF_REJECTED");
    }

    expect((await post({ ...BEARER, origin: "null" })).status).toBe(403);
  });

  it("compares Origin with PUBLIC_BASE_URL when it is set", async () => {
    const app = createApp({
      getContainer: () => b.c,
      logger: nullLogger,
      publicBaseUrl: "https://app.example.com",
    });
    const send = (origin: string): Promise<Response> =>
      Promise.resolve(
        app.request("https://internal.local/api/terms/accept", { method: "POST", headers: { ...BEARER, origin } }),
      );
    expect((await send("https://app.example.com")).status).not.toBe(403);
    expect((await send("https://evil.example")).status).toBe(403);
  });

  it("honours X-Forwarded-Proto only when the proxy is trusted", async () => {
    const send = (trustProxy: boolean): Promise<Response> => {
      const app = createApp({ getContainer: () => b.c, logger: nullLogger, trustProxy });
      return Promise.resolve(
        app.request("http://app.test/api/terms/accept", {
          method: "POST",
          headers: { ...BEARER, origin: "https://app.test", "x-forwarded-proto": "https" },
        }),
      );
    };
    expect((await send(true)).status).not.toBe(403);
    expect((await send(false)).status).toBe(403);
  });

  it("never blocks safe methods", async () => {
    const res = await b.app.request("/api/anlatimlar", {
      headers: { "sec-fetch-site": "cross-site", origin: "https://evil.example" },
    });
    expect(res.status).toBe(200);
  });
});

describe("session cookie on GET", () => {
  it("authenticates GET requests such as the job event stream (EventSource sends no headers)", async () => {
    const created = await post({ ...BEARER, "sec-fetch-site": "same-origin" });
    const id = ((await created.json()) as { job: { id: string } }).job.id;
    const events = await b.app.request(`/api/jobs/${id}/events`, { headers: COOKIE });
    expect(events.status).toBe(200);
    await events.body?.cancel();
    const me = await b.app.request("/api/me", { headers: COOKIE });
    expect(((await me.json()) as { user: { id: string } | null }).user?.id).toBe("tester");

    const anon = await b.app.request("/api/me", { method: "POST", headers: NO_AUTH });
    expect(anon.status).not.toBe(200);
    await b.finish(id);
  });
});
