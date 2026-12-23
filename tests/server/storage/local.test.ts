import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InvalidKeyError } from "../../../src/server/storage/errors";
import { LocalStorage, verifySignedPath } from "../../../src/server/storage/local";
import { tempDir } from "../../support/tmp";

const SECRET = "test-secret";
const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array | null) => (b ? new TextDecoder().decode(b) : null);

describe("LocalStorage", () => {
  let tmp: ReturnType<typeof tempDir>;
  const now = 1_700_000_000_000;
  let s: LocalStorage;
  beforeEach(() => {
    tmp = tempDir("local-storage");
    s = new LocalStorage({ dir: tmp.dir, publicPrefix: "/files/", signingSecret: SECRET, now: () => now });
  });
  afterEach(() => tmp.cleanup());

  it("maps public keys to <dir>/public/<key> and /files/<key>", async () => {
    await s.put("jobs/a/x.xml", enc("<a/>"), { contentType: "application/xml", visibility: "public" });
    expect(existsSync(join(tmp.dir, "public", "jobs", "a", "x.xml"))).toBe(true);
    expect(s.publicUrl("jobs/a/x.xml")).toBe("/files/jobs/a/x.xml");
    expect(dec(await s.getBytes("jobs/a/x.xml", "public"))).toBe("<a/>");
    expect(await s.exists("jobs/a/x.xml", "public")).toBe(true);
    expect(await s.exists("jobs/a/x.xml", "private")).toBe(false);
  });

  it("returns null for missing objects and supports streams", async () => {
    expect(await s.getBytes("nope", "private")).toBeNull();
    expect(await s.getStream("nope", "private")).toBeNull();
    await s.put("a/b.json", Readable.from([Buffer.from("{"), Buffer.from("}")]), {
      contentType: "application/json",
      visibility: "private",
    });
    const got = await s.getStream("a/b.json", "private");
    expect(got?.size).toBe(2);
    expect(got?.contentType).toBe("application/json");
    const chunks: Buffer[] = [];
    for await (const c of got!.stream) chunks.push(Buffer.from(c as Uint8Array));
    expect(Buffer.concat(chunks).toString()).toBe("{}");
  });

  it("writes atomically (no tmp files left, failed stream leaves no target)", async () => {
    await s.put("d/f.bin", enc("1"), { contentType: "x/y", visibility: "public" });
    await s.put("d/f.bin", enc("2"), { contentType: "x/y", visibility: "public" });
    expect(readdirSync(join(tmp.dir, "public", "d"))).toEqual(["f.bin"]);
    const bad = new Readable({
      read() {
        this.destroy(new Error("boom"));
      },
    });
    await expect(s.put("d/g.bin", bad, { contentType: "x/y", visibility: "public" })).rejects.toThrow();
    expect(readdirSync(join(tmp.dir, "public", "d"))).toEqual(["f.bin"]);
  });

  it.each(["/abs", "a/../b", "..", "a\\b", "a//b", "café", "", "a".repeat(513), "a/./b", "a?b"])(
    "rejects invalid key %j",
    async (key) => {
      await expect(s.put(key, enc("x"), { contentType: "x/y", visibility: "public" })).rejects.toBeInstanceOf(
        InvalidKeyError,
      );
      expect(() => s.publicUrl(key)).toThrow(InvalidKeyError);
    },
  );

  it("signs private URLs and verifies them", async () => {
    const url = await s.signedUrl("p/secret.mp3", "private", 60);
    const u = new URL(url, "http://x");
    expect(u.pathname).toBe("/files-private/p/secret.mp3");
    expect(verifySignedPath(u.pathname, u.searchParams, SECRET, now)).toBe("p/secret.mp3");
    expect(verifySignedPath(u.pathname, u.searchParams, "other", now)).toBeNull();
    expect(verifySignedPath("/files-private/p/other.mp3", u.searchParams, SECRET, now)).toBeNull();
    expect(verifySignedPath(u.pathname, u.searchParams, SECRET, now + 61_000)).toBeNull();
    expect(verifySignedPath(u.pathname, { exp: u.searchParams.get("exp") ?? undefined }, SECRET, now)).toBeNull();
    expect(verifySignedPath("/files-private/../x", u.searchParams, SECRET, now)).toBeNull();
  });

  it("signedUrl of a public key is its public URL", async () => {
    expect(await s.signedUrl("a/b", "public", 10)).toBe("/files/a/b");
  });

  it("deletePrefix removes recursively and counts", async () => {
    for (const k of ["jobs/1/a", "jobs/1/sub/b", "jobs/10/c", "jobs/2/d"]) {
      await s.put(k, enc("x"), { contentType: "x/y", visibility: "public" });
    }
    expect(await s.deletePrefix("jobs/1/", "public")).toBe(2);
    expect(await s.exists("jobs/10/c", "public")).toBe(true);
    expect(await s.exists("jobs/1/a", "public")).toBe(false);
    expect(await s.deletePrefix("jobs/1/", "public")).toBe(0);
    expect(await s.deletePrefix("jobs/1", "public")).toBe(1);
    expect(existsSync(join(tmp.dir, "public", "jobs", "1"))).toBe(false);
  });

  it("uses an ephemeral secret when none is given", async () => {
    const warns: string[] = [];
    const logger = { info() {}, warn: (m: string) => void warns.push(m), error() {}, child: () => logger };
    const e = new LocalStorage({ dir: tmp.dir, publicPrefix: "/files", logger });
    expect(warns.length).toBe(1);
    const u = new URL(await e.signedUrl("k", "private", 30), "http://x");
    expect(verifySignedPath(u.pathname, u.searchParams, e.signingSecret)).toBe("k");
  });
});
