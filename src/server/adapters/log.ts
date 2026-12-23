import type { LogFields, Logger } from "../../core/ports";
import { redact } from "../redact";

const ALWAYS_SECRET_KEY = /key|secret|authorization|password/i;
const TOKEN_KEY = /token/i;

export function scrubText(text: string): string {
  return redact(text);
}

export function redactFields(fields: Record<string, unknown>): Record<string, unknown> {
  const clean = (v: unknown): unknown => (typeof v === "string" ? redact(v) : Array.isArray(v) ? v.map(clean) : v);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) {
    out[k] = ALWAYS_SECRET_KEY.test(k) || (TOKEN_KEY.test(k) && typeof v === "string") ? "[redacted]" : clean(v);
  }
  return out;
}

export function createLogger(opts: { sink?: (line: string) => void; base?: LogFields } = {}): Logger {
  const sink = opts.sink ?? ((line: string) => process.stdout.write(line + "\n"));
  const base = opts.base ?? {};
  const emit = (level: string, msg: string, f?: LogFields) => {
    const fields = redactFields({ ...base, ...f });
    sink(JSON.stringify({ ts: new Date().toISOString(), level, msg: redact(msg), ...fields }));
  };
  return {
    info: (m, f) => emit("info", m, f),
    warn: (m, f) => emit("warn", m, f),
    error: (m, f) => emit("error", m, f),
    child: (f) => createLogger({ ...opts, sink, base: { ...base, ...f } }),
  };
}

export const nullLogger: Logger = {
  info() {},
  warn() {},
  error() {},
  child() {
    return nullLogger;
  },
};
