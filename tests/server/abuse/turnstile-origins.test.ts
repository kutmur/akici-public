import { describe, expect, it } from "vitest";
import { createTurnstileVerifier, turnstileHostnames } from "../../../src/server/abuse/turnstile";
import { nullLogger } from "../../../src/server/adapters/log";
import { loadCorsConfig } from "../../../src/server/config";
import { jsonResponse, scriptedFetch } from "../../support/fetch";

const SECRET = "ts-secret-value-123456";
const TOKEN = "tok-abcdef-987654";
const PUBLIC_BASE_URL = "https://akici.example.com";
const CORS_ORIGINS = "https://app.akici.example.com,https://Www.Akici.Example.com";

const success = (hostname: string) => jsonResponse({ success: true, hostname, action: "generate" });

function verifierFor(hostnames: readonly string[], replies: Response[]) {
  const s = scriptedFetch(replies);
  const v = createTurnstileVerifier({
    secretKey: SECRET,
    failOpen: false,
    hostnames,
    fetch: s.fetch,
    logger: nullLogger,
  });
  return { v, calls: s.calls };
}

describe("turnstile hostnames from CORS allowed origins", () => {
  it("adds the hostname of every CORS allowed origin next to the public base URL", () => {
    const origins = loadCorsConfig({ NODE_ENV: "production", CORS_ALLOWED_ORIGINS: CORS_ORIGINS }).allowedOrigins;
    expect(turnstileHostnames(PUBLIC_BASE_URL, true, origins)).toEqual([
      "akici.example.com",
      "app.akici.example.com",
      "www.akici.example.com",
    ]);
  });

  it("deduplicates a CORS origin that matches the public base URL host and keeps localhost outside production", () => {
    expect(turnstileHostnames(PUBLIC_BASE_URL, false, ["https://akici.example.com", "http://localhost:5178"])).toEqual([
      "akici.example.com",
      "localhost",
      "127.0.0.1",
    ]);
  });

  it("uses only the CORS origins when PUBLIC_BASE_URL is unset and skips unparseable entries", () => {
    expect(turnstileHostnames(undefined, true, ["https://app.akici.example.com", "not a url"])).toEqual([
      "app.akici.example.com",
    ]);
  });

  it("keeps the previous result when no CORS origins are configured", () => {
    expect(turnstileHostnames(PUBLIC_BASE_URL, true, [])).toEqual(["akici.example.com"]);
    expect(turnstileHostnames(PUBLIC_BASE_URL, true)).toEqual(["akici.example.com"]);
  });

  it("drops loopback hosts from CORS origins and the public base URL in production", () => {
    const origins = loadCorsConfig({
      NODE_ENV: "production",
      CORS_ALLOWED_ORIGINS:
        "http://localhost:5178,http://127.0.0.1:5178,http://[::1]:5178,https://app.akici.example.com",
    }).allowedOrigins;
    expect(origins).toHaveLength(4);
    expect(turnstileHostnames(PUBLIC_BASE_URL, true, origins)).toEqual(["akici.example.com", "app.akici.example.com"]);
    expect(turnstileHostnames("http://localhost:3000", true, origins)).toEqual(["app.akici.example.com"]);
    expect(turnstileHostnames(PUBLIC_BASE_URL, false, origins)).toContain("localhost");
  });

  it("accepts a token whose hostname is a CORS allowed origin host and rejects other hosts", async () => {
    const origins = loadCorsConfig({ NODE_ENV: "production", CORS_ALLOWED_ORIGINS: CORS_ORIGINS }).allowedOrigins;
    const hostnames = turnstileHostnames(PUBLIC_BASE_URL, true, origins);
    const { v, calls } = verifierFor(hostnames, [
      success("app.akici.example.com"),
      success("WWW.akici.example.com"),
      success("akici.example.com"),
      success("evil.example.net"),
      success("app.akici.example.com.evil.example.net"),
      success("localhost"),
    ]);
    expect(await v.verify(TOKEN, null, "generate")).toBe("ok");
    expect(await v.verify(TOKEN, null, "generate")).toBe("ok");
    expect(await v.verify(TOKEN, null, "generate")).toBe("ok");
    expect(await v.verify(TOKEN, null, "generate")).toBe("invalid");
    expect(await v.verify(TOKEN, null, "generate")).toBe("invalid");
    expect(await v.verify(TOKEN, null, "generate")).toBe("invalid");
    expect(calls).toHaveLength(6);
  });

  it("rejects a CORS origin host when the origins were not passed to the verifier", async () => {
    const { v } = verifierFor(turnstileHostnames(PUBLIC_BASE_URL, true), [success("app.akici.example.com")]);
    expect(await v.verify(TOKEN, null, "generate")).toBe("invalid");
  });
});
