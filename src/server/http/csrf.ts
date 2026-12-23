import type { Context, MiddlewareHandler } from "hono";
import { HttpError } from "./util";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export interface CsrfOptions {
  publicBaseUrl?: string;

  trustProxy: boolean;

  allowedOrigins?: ReadonlySet<string>;
}

function originOf(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}

function ownOrigins(c: Context, opts: CsrfOptions): Set<string> {
  const out = new Set<string>();
  const configured = originOf(opts.publicBaseUrl);
  if (configured) out.add(configured);
  const url = new URL(c.req.url);
  let proto = url.protocol.replace(/:$/, "");
  if (opts.trustProxy) {
    const fwd = c.req.header("x-forwarded-proto")?.split(",").pop()?.trim().toLowerCase();
    if (fwd === "http" || fwd === "https") proto = fwd;
  }
  const host = c.req.header("host") ?? url.host;
  const derived = originOf(`${proto}://${host}`);
  if (derived) out.add(derived);
  return out;
}

export function csrfGuard(opts: CsrfOptions): MiddlewareHandler {
  return async (c, next) => {
    if (!SAFE_METHODS.has(c.req.method.toUpperCase())) {
      const site = c.req.header("sec-fetch-site")?.toLowerCase();
      const origin = c.req.header("origin");
      const normalized = origin?.trim().toLowerCase();
      const listed = normalized !== undefined && (opts.allowedOrigins?.has(normalized) ?? false);
      const rejected =
        !listed && (site === "cross-site" || (normalized !== undefined && !ownOrigins(c, opts).has(normalized)));
      if (rejected) throw new HttpError(403, "CSRF_REJECTED", "Cross-site request rejected.");
    }
    await next();
  };
}
