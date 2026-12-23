import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readdir, rename, rm, rmdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import type { StoragePort, StorageVisibility } from "../../core/ports/storage";
import type { Logger } from "../../core/ports";
import { StorageError } from "./errors";
import { assertValidKey, assertValidPrefix } from "./keys";

export const PRIVATE_URL_PREFIX = "/files-private";

export interface LocalStorageOptions {
  dir: string;

  publicPrefix: string;

  signingSecret?: string;
  logger?: Logger;
  now?: () => number;
}

const CONTENT_TYPES: Record<string, string> = {
  xml: "application/xml",
  json: "application/json",
  mp3: "audio/mpeg",
  ogg: "audio/ogg",
  opus: "audio/ogg",
  wav: "audio/wav",
  txt: "text/plain",
};

function sign(secret: string, key: string, exp: number): string {
  return createHmac("sha256", secret).update(`${key}\n${exp}`).digest("hex");
}

export function verifySignedPath(
  path: string,
  query: URLSearchParams | Record<string, string | undefined>,
  secret: string,
  nowMs: number = Date.now(),
): string | null {
  if (!path.startsWith(`${PRIVATE_URL_PREFIX}/`)) return null;
  let key: string;
  try {
    key = decodeURIComponent(path.slice(PRIVATE_URL_PREFIX.length + 1));
    assertValidKey(key);
  } catch {
    return null;
  }
  const get = (n: string): string | undefined =>
    query instanceof URLSearchParams ? (query.get(n) ?? undefined) : query[n];
  const expRaw = get("exp");
  const sig = get("sig");
  if (!expRaw || !sig || !/^\d{1,15}$/.test(expRaw) || !/^[0-9a-f]{64}$/.test(sig)) return null;
  const exp = Number(expRaw);
  if (exp * 1000 < nowMs) return null;
  const want = Buffer.from(sign(secret, key, exp), "hex");
  const got = Buffer.from(sig, "hex");
  return want.length === got.length && timingSafeEqual(want, got) ? key : null;
}

export class LocalStorage implements StoragePort {
  private readonly root: string;
  private readonly prefix: string;
  private readonly secret: string;
  private readonly now: () => number;

  constructor(opts: LocalStorageOptions) {
    this.root = resolve(opts.dir);
    this.prefix = opts.publicPrefix.replace(/\/+$/, "");
    this.now = opts.now ?? Date.now;
    if (opts.signingSecret) this.secret = opts.signingSecret;
    else {
      this.secret = randomBytes(32).toString("hex");
      opts.logger?.warn("STORAGE_SIGNING_SECRET is not set; signed URLs use an ephemeral secret and die on restart");
    }
  }

  get signingSecret(): string {
    return this.secret;
  }

  private base(vis: StorageVisibility): string {
    return join(this.root, vis);
  }

  private pathOf(key: string, vis: StorageVisibility): string {
    assertValidKey(key);
    const base = this.base(vis);
    const p = resolve(base, key);
    if (!p.startsWith(base + sep)) throw new StorageError("Storage path escapes the root.");
    return p;
  }

  async put(
    key: string,
    body: Uint8Array | NodeJS.ReadableStream,
    opts: { contentType: string; visibility: StorageVisibility; cacheControl?: string },
  ): Promise<void> {
    const path = this.pathOf(key, opts.visibility);
    await mkdir(dirname(path), { recursive: true });
    const tmp = `${path}.${randomBytes(6).toString("hex")}.tmp`;
    try {
      if (body instanceof Uint8Array) await writeFile(tmp, body);
      else await pipeline(body, createWriteStream(tmp));
      await rename(tmp, path);
    } catch (e) {
      await rm(tmp, { force: true });
      throw new StorageError("Local storage write failed.", undefined, { cause: e });
    }
  }

  async getBytes(key: string, visibility: StorageVisibility): Promise<Uint8Array | null> {
    const path = this.pathOf(key, visibility);
    try {
      return new Uint8Array(await readFile(path));
    } catch (e) {
      if (isNotFound(e)) return null;
      throw new StorageError("Local storage read failed.", undefined, { cause: e });
    }
  }

  async getStream(
    key: string,
    visibility: StorageVisibility,
  ): Promise<{ stream: NodeJS.ReadableStream; contentType?: string; size?: number } | null> {
    const path = this.pathOf(key, visibility);
    try {
      const st = await stat(path);
      if (!st.isFile()) return null;
      const ext = key.slice(key.lastIndexOf(".") + 1).toLowerCase();
      return { stream: createReadStream(path), contentType: CONTENT_TYPES[ext], size: st.size };
    } catch (e) {
      if (isNotFound(e)) return null;
      throw new StorageError("Local storage read failed.", undefined, { cause: e });
    }
  }

  async exists(key: string, visibility: StorageVisibility): Promise<boolean> {
    try {
      return (await stat(this.pathOf(key, visibility))).isFile();
    } catch (e) {
      if (isNotFound(e)) return false;
      throw new StorageError("Local storage stat failed.", undefined, { cause: e });
    }
  }

  publicUrl(key: string): string {
    assertValidKey(key);
    return `${this.prefix}/${key}`;
  }

  async signedUrl(key: string, visibility: StorageVisibility, ttlSec: number): Promise<string> {
    assertValidKey(key);
    if (visibility === "public") return this.publicUrl(key);
    const exp = Math.floor(this.now() / 1000) + Math.max(1, Math.floor(ttlSec));
    return `${PRIVATE_URL_PREFIX}/${key}?exp=${exp}&sig=${sign(this.secret, key, exp)}`;
  }

  async deletePrefix(prefix: string, visibility: StorageVisibility): Promise<number> {
    assertValidPrefix(prefix);
    const base = this.base(visibility);
    const slash = prefix.lastIndexOf("/");
    const startDir = slash >= 0 ? join(base, prefix.slice(0, slash)) : base;
    const files = await listFiles(startDir);
    let n = 0;
    for (const f of files) {
      const key = f
        .slice(base.length + 1)
        .split(sep)
        .join("/");
      if (!key.startsWith(prefix)) continue;
      await rm(f, { force: true });
      n++;
    }
    await pruneEmpty(startDir, base);
    return n;
  }
}

function isNotFound(e: unknown): boolean {
  const code = typeof e === "object" && e !== null ? (e as { code?: unknown }).code : undefined;
  return code === "ENOENT" || code === "ENOTDIR";
}

async function listFiles(dir: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (e) {
    if (isNotFound(e)) return [];
    throw new StorageError("Local storage list failed.", undefined, { cause: e });
  }
  const out: string[] = [];
  for (const ent of entries) {
    const p = join(dir, ent.name);
    if (ent.isDirectory()) out.push(...(await listFiles(p)));
    else out.push(p);
  }
  return out;
}

async function pruneEmpty(dir: string, stop: string): Promise<void> {
  await pruneDown(dir);
  let cur = dirname(dir);
  while (cur.length > stop.length && cur.startsWith(stop)) {
    try {
      const names = await readdir(cur);
      if (names.length > 0) return;
      await rmdir(cur);
    } catch {
      return;
    }
    cur = dirname(cur);
  }
}

async function pruneDown(dir: string): Promise<void> {
  try {
    for (const ent of await readdir(dir, { withFileTypes: true })) {
      if (ent.isDirectory()) await pruneDown(join(dir, ent.name));
    }
    if ((await readdir(dir)).length === 0) await rmdir(dir);
  } catch {}
}
