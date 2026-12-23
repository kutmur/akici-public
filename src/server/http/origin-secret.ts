import { timingSafeEqual } from "node:crypto";
import type { MiddlewareHandler } from "hono";
import { errorResponse } from "./util";

export const ORIGIN_SECRET_HEADER = "x-origin-secret";
export const ORIGIN_SECRET_MIN_LENGTH = 16;

const EXEMPT_PATHS = new Set(["/healthz"]);

function equalConstantTime(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  const width = Math.max(left.length, right.length, 1);
  const padL = Buffer.alloc(width);
  const padR = Buffer.alloc(width);
  left.copy(padL);
  right.copy(padR);
  return timingSafeEqual(padL, padR) && left.length === right.length;
}

export function originSecretGuard(secret: string | undefined): MiddlewareHandler | undefined {
  const expected = secret?.trim();
  if (!expected) return undefined;
  return async (cx, next) => {
    if (EXEMPT_PATHS.has(new URL(cx.req.url).pathname)) return next();
    const got = cx.req.header(ORIGIN_SECRET_HEADER);
    if (got === undefined || !equalConstantTime(got, expected)) {
      return errorResponse(403, "FORBIDDEN", "Forbidden.");
    }
    return next();
  };
}
