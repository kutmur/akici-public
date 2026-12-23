const enc = new TextEncoder();

export const jsonResponse = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

export function sseResponse(lines: string[], chunkSize = 7, headers: Record<string, string> = {}): Response {
  const bytes = enc.encode(lines.join("\n") + "\n");
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (let i = 0; i < bytes.length; i += chunkSize) c.enqueue(bytes.slice(i, i + chunkSize));
      c.close();
    },
  });
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream", ...headers } });
}

export function scriptedFetch(replies: Array<Response | (() => Response)>) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  let i = 0;
  const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    const next = replies[i++];
    if (!next) throw new Error(`unexpected fetch #${i}: ${String(input)}`);
    return typeof next === "function" ? next() : next;
  }) as unknown as typeof fetch;
  return { fetch: fn, calls };
}
