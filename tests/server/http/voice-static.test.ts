import { existsSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join, relative, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tempDir } from "../../support/tmp";
import { nullLogger } from "../../../src/server/adapters/log";
import { createTestDb } from "../../../src/server/db/testing";
import { closingWith, seedTestUser, withDefaultTestHeaders } from "../pipeline/helpers";
import { createContainer } from "../../../src/server/container";
import { createApiHandler } from "../../../src/server/http/router";
import { createVoiceStaticHandler, resolveVoiceDir, resolveVoiceFile } from "../../../src/server/http/voice-static";

let tmp: ReturnType<typeof tempDir>;
beforeEach(() => {
  tmp = tempDir("voice-static");
});
afterEach(() => {
  vi.restoreAllMocks();
  tmp.cleanup();
});

describe("resolveVoiceDir", () => {
  it("puts fake-vendor audio under out/fake-voice, outside public/", () => {
    const root = tmp.dir;
    const dir = resolveVoiceDir(root, true);
    expect(dir).toBe(join(root, "out", "fake-voice"));
    expect(relative(join(root, "public"), dir).startsWith("..")).toBe(true);
  });

  it("stages real-vendor audio under out/voice-staging, outside public/", () => {
    const dir = resolveVoiceDir(tmp.dir, false);
    expect(dir).toBe(join(tmp.dir, "out", "voice-staging"));
    expect(relative(join(tmp.dir, "public"), dir).startsWith("..")).toBe(true);
  });
});

describe("fake pipeline output location", () => {
  it("writes WAVs and the manifest under out/fake-voice and nothing under public/", async () => {
    const root = tmp.dir;
    vi.spyOn(process, "cwd").mockReturnValue(root);
    const db = await createTestDb();
    const c = await createContainer(
      { FAKE_VENDORS: "1", AKICI_PROMPT_CACHE: "0", PGLITE_MEMORY: "1", QUOTA_DAILY: "10" },
      {
        db,
        fakeDelayScale: 0,
        logger: nullLogger,
        pricing: {
          hasLlmPrice: () => true,
          hasTtsPrice: () => true,
          llmCost: () => ({ usd: 0, cr: 0 }),
          ttsCost: () => ({ usd: 0, cr: 0 }),
        },
      },
    );
    await seedTestUser(c.users, c.auth.termsVersion);
    const handler = withDefaultTestHeaders(createApiHandler({ getContainer: () => c, logger: nullLogger }));
    const server = createServer((req, res) => handler(req, res, () => res.writeHead(404).end()));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const r = await fetch(`${base}/api/jobs`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ prompt: "Photosynthesis", language: "en" }),
      });
      expect(r.status).toBe(202);
      const { job } = (await r.json()) as { job: { id: string } };
      let status = "";
      for (let i = 0; i < 200 && status !== "ready" && status !== "failed"; i++) {
        status = ((await (await fetch(`${base}/api/jobs/${job.id}`)).json()) as { job: { status: string } }).job.status;
        if (status !== "ready" && status !== "failed") await new Promise((r2) => setTimeout(r2, 25));
      }
      expect(status).toBe("ready");
    } finally {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
      await closingWith(c, db).close();
    }
    const fake = resolveVoiceDir(root, true);
    expect(existsSync(join(fake, "manifest.json"))).toBe(true);
    expect(readdirSync(fake).some((f) => f.endsWith(".wav"))).toBe(true);
    expect(existsSync(join(root, "public"))).toBe(false);
  });
});

describe("resolveVoiceFile", () => {
  const dir = "/srv/voice-root";

  it("accepts the manifest and wav files with the right mime", () => {
    expect(resolveVoiceFile(dir, "/voice/manifest.json")).toEqual({
      path: resolve(dir, "manifest.json"),
      mime: "application/json",
    });
    expect(resolveVoiceFile(dir, "/voice/abc.wav")).toEqual({ path: resolve(dir, "abc.wav"), mime: "audio/wav" });
    expect(resolveVoiceFile(dir, "/voice/ABC.WAV")?.mime).toBe("audio/wav");
    expect(resolveVoiceFile(dir, "/voice/x.wav")?.mime).toBe("audio/wav");
  });

  it.each([
    ["dot-dot", "/voice/../secret.wav"],
    ["nested dot-dot", "/voice/a/../../secret.wav"],
    ["encoded dot-dot", "/voice/%2e%2e%2fsecret.wav"],
    ["absolute escape", "/voice//etc/passwd.json"],
    ["NUL", "/voice/a%00.wav"],
    ["bad encoding", "/voice/%E0%A4%A.wav"],
    ["unsupported extension", "/voice/notes.txt"],
    ["json other than the manifest", "/voice/other.json"],
    ["nested manifest", "/voice/sub/manifest.json"],
    ["nested wav", "/voice/sub/x.wav"],
    ["no extension", "/voice/abc"],
    ["empty name", "/voice/"],
    ["wrong prefix", "/other/abc.wav"],
    ["prefix lookalike", "/voices/abc.wav"],
  ])("rejects %s", (_name, pathname) => {
    expect(resolveVoiceFile(dir, pathname)).toBeUndefined();
  });
});

describe("createVoiceStaticHandler", () => {
  let server: Server;
  let base = "";

  async function serve(dir: string): Promise<void> {
    const h = createVoiceStaticHandler(dir);
    server = createServer((req, res) => h(req, res, () => res.writeHead(404, { "x-next": "1" }).end("next")));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }
  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });

  it("serves an existing file with its mime type and no-store caching", async () => {
    mkdirSync(tmp.dir, { recursive: true });
    writeFileSync(join(tmp.dir, "a.wav"), Buffer.from([1, 2, 3, 4]));
    await serve(tmp.dir);
    const r = await fetch(`${base}/voice/a.wav`);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("audio/wav");
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect([...new Uint8Array(await r.arrayBuffer())]).toEqual([1, 2, 3, 4]);
  });

  it("answers HEAD without a body", async () => {
    writeFileSync(join(tmp.dir, "manifest.json"), "{}");
    await serve(tmp.dir);
    const r = await fetch(`${base}/voice/manifest.json`, { method: "HEAD" });
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("application/json");
    expect(r.headers.get("content-length")).toBe("2");
    expect(await r.text()).toBe("");
  });

  it("calls next() for a missing file", async () => {
    await serve(tmp.dir);
    const r = await fetch(`${base}/voice/missing.wav`);
    expect(r.status).toBe(404);
    expect(r.headers.get("x-next")).toBe("1");
  });

  it("calls next() for a directory named like a file", async () => {
    mkdirSync(join(tmp.dir, "dir.wav"));
    await serve(tmp.dir);
    expect((await fetch(`${base}/voice/dir.wav`)).headers.get("x-next")).toBe("1");
  });

  it("calls next() for POST even when the file exists", async () => {
    writeFileSync(join(tmp.dir, "a.wav"), "x");
    await serve(tmp.dir);
    const r = await fetch(`${base}/voice/a.wav`, { method: "POST" });
    expect(r.headers.get("x-next")).toBe("1");
  });

  it("calls next() for non-voice paths and rejected extensions", async () => {
    writeFileSync(join(tmp.dir, "a.txt"), "x");
    await serve(tmp.dir);
    expect((await fetch(`${base}/voice/a.txt`)).headers.get("x-next")).toBe("1");
    expect((await fetch(`${base}/api/credits`)).headers.get("x-next")).toBe("1");
  });

  function trySymlink(target: string, path: string): boolean {
    try {
      symlinkSync(target, path);
      return true;
    } catch {
      return false;
    }
  }

  it("calls next() for a symlink pointing to a file outside the voice dir", async (ctx) => {
    const outside = tempDir("voice-outside");
    try {
      writeFileSync(join(outside.dir, "secret.wav"), "secret");
      mkdirSync(join(tmp.dir, "voice"));
      if (!trySymlink(join(outside.dir, "secret.wav"), join(tmp.dir, "voice", "leak.wav"))) return ctx.skip();
      await serve(join(tmp.dir, "voice"));
      const r = await fetch(`${base}/voice/leak.wav`);
      expect(r.status).toBe(404);
      expect(r.headers.get("x-next")).toBe("1");
    } finally {
      outside.cleanup();
    }
  });

  it("may serve a symlink pointing to a file inside the voice dir", async (ctx) => {
    writeFileSync(join(tmp.dir, "real.wav"), Buffer.from([9, 8]));
    if (!trySymlink(join(tmp.dir, "real.wav"), join(tmp.dir, "alias.wav"))) return ctx.skip();
    await serve(tmp.dir);
    const r = await fetch(`${base}/voice/alias.wav`);
    expect(r.status).toBe(200);
    expect([...new Uint8Array(await r.arrayBuffer())]).toEqual([9, 8]);
  });

  it("calls next() for json other than the manifest even when it exists", async () => {
    writeFileSync(join(tmp.dir, "other.json"), "{}");
    await serve(tmp.dir);
    expect((await fetch(`${base}/voice/other.json`)).headers.get("x-next")).toBe("1");
  });
});
