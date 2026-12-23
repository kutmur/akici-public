import type { Context } from "hono";
import { ConfigError } from "../../core/errors";
import type { Logger } from "../../core/ports";
import { isCloudflareIp } from "./ip-range";

export const MAX_BODY = 16 * 1024;

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

export function emptyResponse(status: 204): Response {
  return new Response(null, { status });
}

export function errorResponse(
  status: number,
  code: string,
  message: string,
  extra: Record<string, unknown> = {},
): Response {
  return jsonResponse(status, { error: { code, message, ...extra } });
}

export async function readBody(req: Request): Promise<string> {
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY) {
      await reader.cancel().catch(() => undefined);
      throw new HttpError(413, "PAYLOAD_TOO_LARGE", "Request body is too large.");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function trustProxyFromEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.TRUST_PROXY === "1";
}

export function cloudflareOnlyFromEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.CLOUDFLARE_ONLY === "1";
}

export function assertTrustProxyOnHeroku(env: NodeJS.ProcessEnv = process.env): void {
  if (!(env.DYNO?.trim() || env.HEROKU_APP_NAME?.trim()) || trustProxyFromEnv(env)) return;
  throw new ConfigError(
    "On Heroku set TRUST_PROXY=1 (and TRUST_PROXY_HOPS: 1 behind Heroku alone, 2 behind Cloudflare + Heroku); " +
      "without it every client shares the router address for rate limits.",
  );
}

export function trustProxyHopsFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.TRUST_PROXY_HOPS?.trim();
  if (raw === undefined || raw === "") return 1;
  const n = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n) || n < 1) {
    throw new ConfigError("Missing or invalid environment variables: TRUST_PROXY_HOPS (an integer >= 1).");
  }
  return n;
}

function socketAddress(env: unknown): string | undefined {
  if (typeof env !== "object" || env === null || !("incoming" in env)) return undefined;
  const incoming = env.incoming;
  if (typeof incoming !== "object" || incoming === null || !("socket" in incoming)) return undefined;
  const socket = incoming.socket;
  if (typeof socket !== "object" || socket === null || !("remoteAddress" in socket)) return undefined;
  return typeof socket.remoteAddress === "string" ? socket.remoteAddress : undefined;
}

let fallbackWarned = false;

export function resetClientIpWarning(): void {
  fallbackWarned = false;
}

function warnFallbackOnce(logger: Logger | undefined, entries: number, hops: number): void {
  if (fallbackWarned || !logger) return;
  fallbackWarned = true;
  logger.warn("client_ip.fallback", { entries, hops });
}

export function clientIp(
  c: Context,
  trustProxy: boolean = trustProxyFromEnv(),
  hops: number = trustProxyHopsFromEnv(),
  logger?: Logger,
  cloudflareOnly: boolean = cloudflareOnlyFromEnv(),
): string | undefined {
  if (trustProxy) {
    const parts = (c.req.header("x-forwarded-for") ?? "").split(",").map((p) => p.trim());
    const peer = parts[parts.length - 1];
    const viaCloudflare = !cloudflareOnly || (peer !== undefined && isCloudflareIp(peer));
    const entry = !viaCloudflare ? peer : parts.length >= hops ? parts[parts.length - hops] : undefined;
    if (entry) return entry;
    warnFallbackOnce(logger, parts.length, hops);
  }
  return socketAddress(c.env);
}
