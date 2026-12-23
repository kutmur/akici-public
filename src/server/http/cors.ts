import type { MiddlewareHandler } from "hono";

export const CORS_ALLOW_METHODS: readonly string[] = ["GET", "POST", "PUT", "DELETE", "OPTIONS"];
const ALLOW_METHODS = CORS_ALLOW_METHODS.join(", ");
const ALLOW_HEADERS = "authorization, content-type, x-turnstile-token";
const EXPOSE_HEADERS = "retry-after";
const MAX_AGE_SECONDS = "600";

export function corsMiddleware(allowed: ReadonlySet<string>): MiddlewareHandler {
  return async (c, next) => {
    const origin = c.req.header("origin")?.trim().toLowerCase();
    const listed = origin !== undefined && allowed.has(origin);
    if (listed && c.req.method.toUpperCase() === "OPTIONS" && c.req.header("access-control-request-method")) {
      return new Response(null, {
        status: 204,
        headers: {
          "access-control-allow-origin": origin,
          "access-control-allow-credentials": "true",
          "access-control-allow-methods": ALLOW_METHODS,
          "access-control-allow-headers": ALLOW_HEADERS,
          "access-control-max-age": MAX_AGE_SECONDS,
          vary: "Origin",
        },
      });
    }
    await next();
    if (origin !== undefined) c.res.headers.append("vary", "Origin");
    if (listed) {
      c.res.headers.set("access-control-allow-origin", origin);
      c.res.headers.set("access-control-allow-credentials", "true");
      c.res.headers.set("access-control-expose-headers", EXPOSE_HEADERS);
    }
  };
}
