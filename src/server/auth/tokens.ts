import { FAKE_AUTH_ADMIN_SUFFIX, FAKE_AUTH_PREFIX, SESSION_COOKIE } from "../http/env";

export function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() !== name) continue;
    let v = part.slice(eq + 1).trim();
    if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1);
    if (v === "") return null;
    try {
      return decodeURIComponent(v);
    } catch {
      return v;
    }
  }
  return null;
}

export function extractToken(req: { authorization?: string; cookie?: string; method?: string }): string | null {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(req.authorization ?? "");
  if (m?.[1]) return m[1];
  const method = req.method?.toUpperCase();
  if (method !== "GET" && method !== "HEAD") return null;
  return readCookie(req.cookie, SESSION_COOKIE);
}

const FAKE_ID = /^[A-Za-z0-9_-]{1,64}$/;

export function parseFakeToken(token: string): { id: string; admin: boolean } | null {
  if (!token.startsWith(FAKE_AUTH_PREFIX)) return null;
  let rest = token.slice(FAKE_AUTH_PREFIX.length);
  let admin = false;
  if (rest.endsWith(FAKE_AUTH_ADMIN_SUFFIX)) {
    admin = true;
    rest = rest.slice(0, -FAKE_AUTH_ADMIN_SUFFIX.length);
  }
  return FAKE_ID.test(rest) ? { id: rest, admin } : null;
}
