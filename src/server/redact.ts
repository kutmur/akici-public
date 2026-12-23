const MASK = "[redacted]";
const SECRET_KEY = /key|secret|authorization|password/i;

const GOOGLE_KEY = /AIza[0-9A-Za-z_-]{30,}/g;
const SK_KEY = /sk-[A-Za-z0-9_-]{16,}/g;
const BEARER = /(bearer\s+)[^\s"',;]+/gi;
const ASSIGN =
  /(\b(?:api[_-]?key|key|token|secret|authorization|password)["']?\s*[:=]\s*["']?)(?!bearer\b|\[redacted\])[^\s"',;&]+/gi;

const active = new Map<string, number>();
let forms: string[] = [];

function variantsOf(s: string): string[] {
  const b64 = Buffer.from(s, "utf8").toString("base64");
  const set = new Set<string>([
    s,
    encodeURIComponent(s),
    JSON.stringify(s).slice(1, -1),
    b64,
    b64.replace(/=+$/, ""),
    Buffer.from(s, "utf8").toString("base64url"),
  ]);
  return [...set].filter((v) => v.length > 0);
}

function rebuild(): void {
  const all = new Set<string>();
  for (const s of active.keys()) for (const v of variantsOf(s)) all.add(v);
  forms = [...all].sort((a, b) => b.length - a.length);
}

export function registerSecret(s: string): () => void {
  if (s.length === 0) return () => {};
  active.set(s, (active.get(s) ?? 0) + 1);
  rebuild();
  let done = false;
  return () => {
    if (done) return;
    done = true;
    const n = (active.get(s) ?? 1) - 1;
    if (n <= 0) active.delete(s);
    else active.set(s, n);
    rebuild();
  };
}

export function redact(text: string): string {
  let out = text;
  for (const f of forms) if (out.includes(f)) out = out.split(f).join(MASK);
  return out.replace(GOOGLE_KEY, MASK).replace(SK_KEY, MASK).replace(BEARER, `$1${MASK}`).replace(ASSIGN, `$1${MASK}`);
}

export function redactDeep(value: unknown): unknown {
  return walk(value, new WeakSet<object>());
}

function walk(v: unknown, seen: WeakSet<object>): unknown {
  if (typeof v === "string") return redact(v);
  if (v === null || typeof v !== "object") return v;
  if (seen.has(v)) return "[circular]";
  seen.add(v);
  if (Array.isArray(v)) return v.map((x) => walk(x, seen));
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) out[k] = SECRET_KEY.test(k) ? MASK : walk(x, seen);
  return out;
}
