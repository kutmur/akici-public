import { describe, expect, it } from "vitest";
import { buildDevProxy, proxyKey } from "../../../scripts/dev-proxy";
import { systemClock } from "../../../src/server/adapters/clock";
import { nullLogger } from "../../../src/server/adapters/log";
import type { Container } from "../../../src/server/container";
import { createApp } from "../../../src/server/http/app";
import { InMemoryJobRepository } from "../../../src/server/jobs/repository";
import { DEV_API_PORT, isServerPath, SERVER_PATH_PREFIXES } from "../../../src/shared/server-paths";
import { tempDir } from "../../support/tmp";

const SERVER_RENDERED_SPA_ROUTES = new Set(["/a/:slug"]);

describe("isServerPath", () => {
  it("matches exact prefixes and children only", () => {
    for (const p of SERVER_PATH_PREFIXES) {
      expect(isServerPath(p)).toBe(true);
      expect(isServerPath(`${p}/x/y`)).toBe(true);
      expect(isServerPath(`${p}x`)).toBe(false);
    }
    expect(isServerPath("/")).toBe(false);
    expect(isServerPath("/a/some-slug")).toBe(false);
    expect(isServerPath("/voice-previews/a.mp3")).toBe(false);
    expect(isServerPath("/anlatimlar")).toBe(false);
  });
});

describe("route coverage", () => {
  it("every registered non-SPA route is a server path; /a/:slug is the only allowlisted exception", () => {
    const tmp = tempDir("route-coverage");
    try {
      const repository = new InMemoryJobRepository(systemClock);
      const app = createApp({
        getContainer: () => ({ repository }) as unknown as Container,
        logger: nullLogger,
        staticDir: tmp.dir,
        localFiles: { dir: tmp.dir, prefix: "/files" },
        legacyVoiceDir: tmp.dir,
      });
      const real = app.routes.filter((r) => r.path !== "/*" && r.path !== "*");
      expect(real.length).toBeGreaterThan(10);
      const uncovered = real
        .filter((r) => !SERVER_RENDERED_SPA_ROUTES.has(r.path))
        .filter((r) => !isServerPath(r.path.replace(/\/\*$/, "").replace(/\/:[^/]+/g, "/x") || "/"))
        .map((r) => `${r.method} ${r.path}`);
      expect(uncovered).toEqual([]);
      const allowlisted = app.routes.filter((r) => SERVER_RENDERED_SPA_ROUTES.has(r.path));
      expect(allowlisted.length).toBeGreaterThan(0);
    } finally {
      tmp.cleanup();
    }
  });
});

describe("dev proxy", () => {
  it("has exactly one entry per server path prefix, matching it and its children only", () => {
    const proxy = buildDevProxy({});
    expect(Object.keys(proxy).sort()).toEqual(SERVER_PATH_PREFIXES.map(proxyKey).sort());
    for (const p of SERVER_PATH_PREFIXES) {
      const re = new RegExp(proxyKey(p));
      expect(re.test(p)).toBe(true);
      expect(re.test(`${p}/child`)).toBe(true);
      expect(re.test(`${p}x`)).toBe(false);
    }
  });

  it("targets API_PORT or the default and preserves the host", () => {
    for (const entry of Object.values(buildDevProxy({}))) {
      expect(entry).toEqual({ target: `http://localhost:${DEV_API_PORT}`, changeOrigin: false, ws: false });
    }
    for (const entry of Object.values(buildDevProxy({ API_PORT: "9123" }))) {
      expect(entry.target).toBe("http://localhost:9123");
    }
  });
});
