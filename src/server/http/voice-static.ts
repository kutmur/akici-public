import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join, resolve, sep } from "node:path";
import { VOICE_STAGING_DIR } from "../voice/paths";

export function resolveVoiceDir(root: string, fakeVendors: boolean): string {
  return fakeVendors ? join(root, "out", "fake-voice") : join(root, VOICE_STAGING_DIR);
}

const MIME: Record<string, string> = {
  ".wav": "audio/wav",
  ".json": "application/json",
};

const PREFIX = "/voice/";

export function resolveVoiceFile(dir: string, pathname: string): { path: string; mime: string } | undefined {
  if (!pathname.startsWith(PREFIX)) return undefined;
  let rel: string;
  try {
    rel = decodeURIComponent(pathname.slice(PREFIX.length));
  } catch {
    return undefined;
  }
  if (rel === "" || rel.includes("\0")) return undefined;
  const base = resolve(dir);
  const path = resolve(base, rel);
  if (!path.startsWith(base + sep)) return undefined;
  const rest = path.slice(base.length + 1);
  if (rest.includes(sep)) return undefined;
  if (rest === "manifest.json") return { path, mime: MIME[".json"] };
  if (rest.toLowerCase().endsWith(".wav")) return { path, mime: MIME[".wav"] };
  return undefined;
}

export function createVoiceStaticHandler(
  dir: string,
): (req: IncomingMessage, res: ServerResponse, next: () => void) => void {
  return (req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    const hit = resolveVoiceFile(dir, pathname);
    if (!hit) return next();
    Promise.all([realpath(dir), realpath(hit.path)])
      .then(async ([realDir, realFile]) => {
        if (!realFile.startsWith(realDir + sep)) return next();
        const st = await stat(realFile);
        if (!st.isFile()) return next();
        res.writeHead(200, { "content-type": hit.mime, "content-length": st.size, "cache-control": "no-store" });
        if (req.method === "HEAD") return res.end();
        createReadStream(realFile)
          .on("error", () => res.destroy())
          .pipe(res);
      })
      .catch(() => next());
  };
}
