import { randomUUID } from "node:crypto";
import type { MiddlewareHandler } from "hono";
import type { Logger } from "../../core/ports";
import type { AppEnv } from "./env";

export const REQUEST_ID_HEADER = "x-request-id";

const VALID_REQUEST_ID = /^[A-Za-z0-9-]{8,64}$/;

export function requestIdFrom(incoming: string | undefined): string {
  const candidate = incoming?.trim();
  return candidate !== undefined && VALID_REQUEST_ID.test(candidate) ? candidate : randomUUID();
}

export function requestContext(logger: Logger, now: () => number = Date.now): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const requestId = requestIdFrom(c.req.header(REQUEST_ID_HEADER));
    const log = logger.child({ requestId });
    c.set("requestId", requestId);
    c.set("log", log);
    const started = now();
    try {
      await next();
    } finally {
      c.res.headers.set(REQUEST_ID_HEADER, requestId);
      const path = c.req.path;
      if (path === "/api" || path.startsWith("/api/")) {
        log.info("http.request", {
          method: c.req.method,
          path,
          status: c.res.status,
          durationMs: now() - started,
          requestId,
        });
      }
    }
  };
}
