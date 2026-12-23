import { sseResponse } from "../../support/fetch";
import type { LlmConfig } from "../../../src/server/config";
import { FakeClock } from "../../../src/server/adapters/clock";
import { createEvrenClient } from "../../../src/server/adapters/evren/client";
import type { Logger, LogFields } from "../../../src/core/ports";

export const KEY = "sk-evren-SECRETSECRET1234";
export const config: LlmConfig = {
  apiKey: KEY,
  model: "test-model",
  baseUrl: "https://evren.test/v1",
  maxTokens: 4096,
  timeoutMs: 120000,
  thinking: true,
  reasoningEffort: "medium",
};

export const enc = new TextEncoder();

export function sse(lines: string[], chunkSize = 7): Response["body"] {
  return sseResponse(lines, chunkSize).body;
}

export const data = (o: unknown) => `data: ${JSON.stringify(o)}\n`;
export const chunk = (delta: Record<string, unknown>, finish: string | null = null, extra: object = {}) =>
  data({
    id: "c1",
    object: "chat.completion.chunk",
    created: 1,
    model: "test-model",
    choices: [{ index: 0, delta, finish_reason: finish }],
    ...extra,
  });

export function okStream(headers: Record<string, string> = {}, lines?: string[]): Response {
  return new Response(
    sse(
      lines ?? [
        ": keep-alive\n",
        chunk({ role: "assistant", reasoning: "hmm " }),
        ": keep-alive\n",
        chunk({ reasoning_content: "ok" }),
        chunk({ content: "Hel" }),
        chunk({ content: "lo" }, "stop"),
        data({
          id: "c1",
          object: "chat.completion.chunk",
          created: 1,
          model: "test-model",
          choices: [],
          usage: { prompt_tokens: 5, completion_tokens: 9, total_tokens: 14 },
        }),
        "data: [DONE]\n",
      ],
    ),
    {
      status: 200,
      headers: {
        "content-type": "text/event-stream",
        "x-request-id": "req-123",
        "x-evren-daily-remaining-tokens": "999000",
        ...headers,
      },
    },
  );
}

export function errorResponse(
  status: number,
  code: string,
  headers: Record<string, string> = {},
  evren?: Record<string, unknown>,
): Response {
  return new Response(JSON.stringify({ error: { code, message: `msg for ${code}`, ...(evren ? { evren } : {}) } }), {
    status,
    headers: { "content-type": "application/json", "x-request-id": "req-err", ...headers },
  });
}

export const card = (extra: object = {}) =>
  new Response(
    JSON.stringify({ id: "test-model", context_length: 32768, supported_parameters: ["thinking", "seed"], ...extra }),
    {
      status: 200,
      headers: { "content-type": "application/json" },
    },
  );

export interface Call {
  method: string;
  path: string;
  headers: Headers;
  body?: Record<string, unknown>;
}

export function fakeFetch(chat: (() => Response)[], modelCard: () => Response = () => card()) {
  const calls: Call[] = [];
  const f: typeof fetch = async (input, init) => {
    const req = new Request(input, init);
    const path = new URL(req.url).pathname;
    const body = req.method === "POST" ? ((await req.json()) as Record<string, unknown>) : undefined;
    calls.push({ method: req.method, path, headers: req.headers, body });
    if (req.method === "GET") return modelCard();
    const next = chat.shift();
    if (!next) throw new Error("unexpected extra chat call");
    return next();
  };
  return { fetch: f, calls, chatCalls: () => calls.filter((c) => c.method === "POST") };
}

export function memoryLogger() {
  const lines: { level: string; msg: string; f?: LogFields }[] = [];
  const mk = (level: string) => (msg: string, f?: LogFields) => lines.push({ level, msg, f });
  const logger: Logger = { info: mk("info"), warn: mk("warn"), error: mk("error"), child: () => logger };
  return { logger, lines };
}

export function setup(
  chat: (() => Response)[],
  modelCard?: () => Response,
  extra: Partial<Parameters<typeof createEvrenClient>[0]> = {},
) {
  const ff = fakeFetch(chat, modelCard);
  const clock = new FakeClock(1_000_000, true);
  const log = memoryLogger();
  const client = createEvrenClient({
    config,
    logger: log.logger,
    clock,
    fetch: ff.fetch,
    random: () => 1,
    ...extra,
  });
  return { ...ff, clock, client, ...log };
}

export const req = { messages: [{ role: "user" as const, content: "hi" }], temperature: 0.2, maxTokens: 4096 };
