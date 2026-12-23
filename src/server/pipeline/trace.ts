import { appendFile } from "node:fs/promises";
import type { LogFields, Logger } from "../../core/ports";
import { redactFields } from "../adapters/log";
import { redact, redactDeep } from "../redact";

export interface JobTrace {
  readonly jobId: string;

  logger: Logger;

  event(level: "info" | "warn" | "error", msg: string, fields?: Record<string, unknown>): void;

  close(): Promise<void>;
}

export function createJobTrace(opts: { file: string; jobId: string; terminal: Logger; now?: () => Date }): JobTrace {
  const { file, jobId, terminal } = opts;
  const now = opts.now ?? (() => new Date());
  let chain: Promise<void> = Promise.resolve();
  let warned = false;

  const write = (level: string, msg: string, fields: Record<string, unknown>) => {
    const clean = redactDeep(redactFields(fields)) as Record<string, unknown>;
    const line = JSON.stringify({ ts: now().toISOString(), jobId, level, msg: redact(msg), ...clean }) + "\n";
    chain = chain.then(() =>
      appendFile(file, line, "utf8").catch((e: unknown) => {
        if (warned) return;
        warned = true;
        terminal.warn("Trace write failed", { error: e instanceof Error ? e.message : "unknown" });
      }),
    );
  };

  const make = (base: LogFields, term: Logger): Logger => ({
    info: (m, f) => (term.info(m, f), write("info", m, { ...base, ...f })),
    warn: (m, f) => (term.warn(m, f), write("warn", m, { ...base, ...f })),
    error: (m, f) => (term.error(m, f), write("error", m, { ...base, ...f })),
    child: (f) => make({ ...base, ...f }, term.child(f)),
  });

  return {
    jobId,
    logger: make({}, terminal),
    event: (level, msg, fields = {}) => write(level, msg, fields),
    close: () => chain,
  };
}
