import { describe, expect, it } from "vitest";
import { createTurnstileVerifier, turnstileHostnames, TURNSTILE_VERIFY_URL } from "../../../src/server/abuse/turnstile";
import { nullLogger, createLogger } from "../../../src/server/adapters/log";
import { FakeTurnstileVerifier } from "../../../src/server/fakes/fake-turnstile";
import { jsonResponse, scriptedFetch } from "../../support/fetch";

const SECRET = "ts-secret-value-123456";
const TOKEN = "tok-abcdef-987654";
const HOST = "akici.example.com";
const good = (extra: Record<string, unknown> = {}) => ({ success: true, hostname: HOST, action: "generate", ...extra });

describe("turnstile verifier", () => {
  const mk = (f: typeof fetch, logger = nullLogger, timeoutMs?: number) =>
    createTurnstileVerifier({ secretKey: SECRET, failOpen: false, hostnames: [HOST], fetch: f, logger, timeoutMs });

  it("maps success true/false", async () => {
    const s = scriptedFetch([
      jsonResponse(good()),
      jsonResponse({ success: false, hostname: HOST, action: "generate" }),
    ]);
    const v = mk(s.fetch);
    expect(await v.verify(TOKEN, "1.2.3.4", "generate")).toBe("ok");
    expect(await v.verify(TOKEN, "1.2.3.4", "generate")).toBe("invalid");
  });

  it("a success for another hostname is invalid", async () => {
    const s = scriptedFetch([
      jsonResponse(good({ hostname: "evil.example.net" })),
      jsonResponse(good({ hostname: undefined })),
      jsonResponse(good({ hostname: "AKICI.example.com" })),
    ]);
    const v = mk(s.fetch);
    expect(await v.verify(TOKEN, null, "generate")).toBe("invalid");
    expect(await v.verify(TOKEN, null, "generate")).toBe("invalid");
    expect(await v.verify(TOKEN, null, "generate")).toBe("ok");
  });

  it("accepts a mixed-case hostname in the siteverify response", async () => {
    const s = scriptedFetch([
      jsonResponse(good({ hostname: "Akici.Example.COM" })),
      jsonResponse(good({ hostname: "AKICI.EXAMPLE.COM" })),
    ]);
    const v = mk(s.fetch);
    expect(await v.verify(TOKEN, null, "generate")).toBe("ok");
    expect(await v.verify(TOKEN, null, "generate")).toBe("ok");
  });

  it("rejects a success whose hostname is missing, empty or not a string", async () => {
    const { hostname: _omitted, ...noHostname } = good();
    const s = scriptedFetch([
      jsonResponse(noHostname),
      jsonResponse(good({ hostname: null })),
      jsonResponse(good({ hostname: "" })),
      jsonResponse(good({ hostname: 42 })),
    ]);
    const v = mk(s.fetch);
    for (let i = 0; i < 4; i++) expect(await v.verify(TOKEN, null, "generate")).toBe("invalid");
  });

  it("a success for another or a missing action is invalid", async () => {
    const s = scriptedFetch([
      jsonResponse(good({ action: "report" })),
      jsonResponse(good({ action: undefined })),
      jsonResponse(good({ action: "report" })),
    ]);
    const v = mk(s.fetch);
    expect(await v.verify(TOKEN, null, "generate")).toBe("invalid");
    expect(await v.verify(TOKEN, null, "generate")).toBe("invalid");
    expect(await v.verify(TOKEN, null, "report")).toBe("ok");
  });

  it("derives the accepted hostnames from PUBLIC_BASE_URL, adding localhost only outside production", () => {
    expect(turnstileHostnames("https://Akici.example.com/", true)).toEqual(["akici.example.com"]);
    expect(turnstileHostnames("https://akici.example.com", false)).toEqual([
      "akici.example.com",
      "localhost",
      "127.0.0.1",
    ]);
    expect(turnstileHostnames(undefined, true)).toEqual([]);
    expect(turnstileHostnames("not a url", false)).toEqual(["localhost", "127.0.0.1"]);
  });

  it("with no accepted hostnames every success is invalid", async () => {
    const s = scriptedFetch([jsonResponse(good())]);
    const v = createTurnstileVerifier({
      secretKey: SECRET,
      failOpen: false,
      hostnames: [],
      fetch: s.fetch,
      logger: nullLogger,
    });
    expect(await v.verify(TOKEN, null, "generate")).toBe("invalid");
  });

  it("posts form fields secret, response, remoteip", async () => {
    const s = scriptedFetch([jsonResponse(good())]);
    await mk(s.fetch).verify(TOKEN, "9.9.9.9", "generate");
    expect(s.calls[0]!.url).toBe(TURNSTILE_VERIFY_URL);
    const body = new URLSearchParams(String(s.calls[0]!.init?.body));
    expect(body.get("secret")).toBe(SECRET);
    expect(body.get("response")).toBe(TOKEN);
    expect(body.get("remoteip")).toBe("9.9.9.9");
  });

  it("omits remoteip when ip is null", async () => {
    const s = scriptedFetch([jsonResponse(good())]);
    await mk(s.fetch).verify(TOKEN, null, "generate");
    expect(new URLSearchParams(String(s.calls[0]!.init?.body)).has("remoteip")).toBe(false);
  });

  it("empty or missing token is invalid without a network call", async () => {
    const s = scriptedFetch([]);
    const v = mk(s.fetch);
    expect(await v.verify(undefined, null, "generate")).toBe("invalid");
    expect(await v.verify("  ", null, "generate")).toBe("invalid");
    expect(s.calls).toHaveLength(0);
  });

  it("network error, 5xx and timeout are unavailable, with no secret or token logged", async () => {
    const lines: string[] = [];
    const logger = createLogger({ sink: (l) => lines.push(l) });
    const hang = ((_u: unknown, init?: RequestInit) =>
      new Promise((_r, rej) =>
        init?.signal?.addEventListener("abort", () => rej(init.signal?.reason)),
      )) as typeof fetch;
    const boom = (async () => {
      throw new Error(`down ${SECRET} ${TOKEN}`);
    }) as unknown as typeof fetch;
    expect(await mk(boom, logger).verify(TOKEN, null, "generate")).toBe("unavailable");
    expect(await mk(scriptedFetch([jsonResponse({}, 503)]).fetch, logger).verify(TOKEN, null, "generate")).toBe(
      "unavailable",
    );
    expect(await mk(hang, logger, 20).verify(TOKEN, null, "generate")).toBe("unavailable");
    expect(lines.length).toBeGreaterThan(0);
    const all = lines.join("\n");
    expect(all).not.toContain(SECRET);
    expect(all).not.toContain(TOKEN);
  });

  it("exposes failOpen", () => {
    expect(
      createTurnstileVerifier({ secretKey: "s", failOpen: true, hostnames: [], logger: nullLogger }).failOpen,
    ).toBe(true);
  });
});

describe("FakeTurnstileVerifier", () => {
  it("follows the token convention", async () => {
    const v = new FakeTurnstileVerifier();
    expect(await v.verify("anything")).toBe("ok");
    expect(await v.verify("fake-invalid")).toBe("invalid");
    expect(await v.verify("fake-unavailable")).toBe("unavailable");
    expect(await v.verify("")).toBe("invalid");
    expect(await v.verify(undefined)).toBe("invalid");
  });
});
