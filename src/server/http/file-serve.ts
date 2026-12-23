import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { Readable } from "node:stream";

export const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".xml": "application/xml",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".mp3": "audio/mpeg",
  ".opus": "audio/ogg",
  ".ogg": "audio/ogg",
  ".webm": "audio/webm",
  ".wav": "audio/wav",
};

export function mimeFor(path: string): string {
  const dot = path.lastIndexOf(".");
  const ext = dot < 0 ? "" : path.slice(dot).toLowerCase();
  return MIME_TYPES[ext] ?? "application/octet-stream";
}

export interface ResolvedFile {
  path: string;
  size: number;
}

export async function resolveInside(dir: string, rel: string): Promise<ResolvedFile | undefined> {
  if (rel === "" || rel.includes("\0") || rel.includes("\\")) return undefined;
  if (rel.split("/").includes("..")) return undefined;
  const base = resolve(dir);
  const path = resolve(base, rel);
  if (!path.startsWith(base + sep)) return undefined;
  try {
    const [realDir, realFile] = await Promise.all([realpath(base), realpath(path)]);
    if (!realFile.startsWith(realDir + sep)) return undefined;
    const st = await stat(realFile);
    if (!st.isFile()) return undefined;
    return { path: realFile, size: st.size };
  } catch {
    return undefined;
  }
}

export function decodePathTail(tail: string): string | undefined {
  try {
    return decodeURIComponent(tail);
  } catch {
    return undefined;
  }
}

function parseRange(header: string, size: number): { start: number; end: number } | "invalid" | undefined {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return undefined;
  let start: number;
  let end: number;
  if (m[1] === "") {
    if (m[2] === "") return undefined;
    start = Math.max(0, size - Number(m[2]));
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start > end || start >= size) return "invalid";
  return { start, end };
}

export function fileResponse(
  file: ResolvedFile,
  opts: { mime: string; cacheControl: string; range?: string | null },
): Response {
  const headers: Record<string, string> = {
    "content-type": opts.mime,
    "cache-control": opts.cacheControl,
    "accept-ranges": "bytes",
  };
  const range = opts.range ? parseRange(opts.range, file.size) : undefined;
  if (range === "invalid") {
    return new Response(null, { status: 416, headers: { ...headers, "content-range": `bytes */${file.size}` } });
  }
  const toBody = (r: { start: number; end: number } | undefined): ReadableStream<Uint8Array> => {
    const stream = createReadStream(file.path, r ? { start: r.start, end: r.end } : undefined);

    return Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array>;
  };
  if (!range) {
    return new Response(file.size === 0 ? null : toBody(undefined), {
      status: 200,
      headers: { ...headers, "content-length": String(file.size) },
    });
  }
  return new Response(toBody(range), {
    status: 206,
    headers: {
      ...headers,
      "content-length": String(range.end - range.start + 1),
      "content-range": `bytes ${range.start}-${range.end}/${file.size}`,
    },
  });
}
