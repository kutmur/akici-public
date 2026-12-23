const MASK = "[redacted]";
const MAX_DEPTH = 16;

const DROPPED_REQUEST_KEYS = new Set(["headers", "cookies", "data", "query_string"]);
const DROPPED_BODY_KEYS = new Set(["body", "request_body", "response_body", "requestBody", "responseBody"]);

const SECRET_PATTERNS: readonly RegExp[] = [
  /AIza[0-9A-Za-z_-]{20,}/g,
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi,
];

const NAMED_VALUE_PATTERN = /\b(x-turnstile-token|__session)(["']?\s*[:=]\s*["']?)[^\s"';,&]+/gi;
const URL_TAIL_PATTERN = /(\bhttps?:\/\/[^\s?#"'<>]*|^\/[^\s?#"'<>]*)[?#][^\s"'<>]*/g;

export function maskSecrets(input: string): string {
  let out = input.replace(NAMED_VALUE_PATTERN, (_m, name: string, sep: string) => `${name}${sep}${MASK}`);
  for (const p of SECRET_PATTERNS) out = out.replace(p, MASK);
  return out;
}

export function stripUrlTail(input: string): string {
  return input.replace(URL_TAIL_PATTERN, "$1");
}

export function scrubString(input: string): string {
  return stripUrlTail(maskSecrets(input));
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function walk(value: unknown, depth: number): unknown {
  if (typeof value === "string") return scrubString(value);
  if (depth >= MAX_DEPTH) return value;
  if (Array.isArray(value)) return value.map((v) => walk(v, depth + 1));
  if (!isPlainObject(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (DROPPED_BODY_KEYS.has(k)) continue;
    out[k] = walk(v, depth + 1);
  }
  return out;
}

export function scrubEvent<T extends object>(event: T): T {
  const copy = walk(event, 0);
  if (!isPlainObject(copy)) return event;
  const request = copy["request"];
  if (isPlainObject(request)) {
    for (const k of DROPPED_REQUEST_KEYS) delete request[k];
  }
  const user = copy["user"];
  if (isPlainObject(user)) delete user["ip_address"];
  return copy as T;
}

export function scrubBreadcrumb<T extends object>(crumb: T): T {
  const copy = walk(crumb, 0);
  return isPlainObject(copy) ? (copy as T) : crumb;
}
