import { describe, expect, it } from "vitest";
import { PriorityLimiter } from "../../../src/core/priority-limiter";
import { FakeClock } from "../../../src/server/adapters/clock";
import { CapacityGate, fetchWithCapacityRetry } from "../../../src/server/adapters/evren/capacity-retry";
import { createEvrenClient } from "../../../src/server/adapters/evren/client";
import { createEvrenDecider } from "../../../src/server/adapters/evren/decision";
import { createEvrenModerator } from "../../../src/server/adapters/evren/moderation";
import { createEvrenSpeechClient } from "../../../src/server/adapters/evren/speech";
import { encodeWav } from "../../../src/server/tts/wav";
import { tone } from "../../support/audio";
import { card, config, errorResponse, memoryLogger, okStream, req } from "./helpers";

const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await delay(0);
};

function countingFetch() {
  let active = 0;
  let peak = 0;
  const byPath = new Map<string, number>();
  const reply = (path: string, method: string): Response => {
    if (method === "GET") return card();
    if (path.endsWith("/chat/completions")) return okStream();
    if (path.endsWith("/audio/speech")) {
      return new Response(encodeWav(tone(0.05, 24000), 24000), {
        status: 200,
        headers: { "content-type": "audio/wav" },
      });
    }
    if (path.endsWith("/moderations")) return Response.json({ results: [{ flagged: false }] });
    if (path.endsWith("/systemone")) {
      return Response.json({ answers: { mode: { choice: "educational", probabilities: { educational: 0.9 } } } });
    }
    throw new Error(`unexpected path ${path}`);
  };
  const f: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const path = new URL(request.url).pathname;
    byPath.set(path, (byPath.get(path) ?? 0) + 1);
    active++;
    peak = Math.max(peak, active);
    let open = true;
    const done = () => {
      if (open) active--;
      open = false;
    };
    try {
      await delay(2);
      const res = reply(path, request.method);
      const bytes = new Uint8Array(await res.arrayBuffer());
      const body = new ReadableStream<Uint8Array>({
        async pull(c) {
          await delay(2);
          c.enqueue(bytes);
          c.close();
          done();
        },
        cancel() {
          done();
        },
      });
      return new Response(body, { status: res.status, headers: res.headers });
    } catch (e) {
      done();
      throw e;
    }
  };
  return { fetch: f, peak: () => peak, active: () => active, byPath };
}

describe("shared EVREN limiter", () => {
  it("keeps a mixed burst of chat, speech, moderation and intent calls at or below 8 in flight", async () => {
    const limiter = new PriorityLimiter(8, { interactiveReserve: 1 });
    const ff = countingFetch();
    const log = memoryLogger();
    const clock = new FakeClock(1_000_000, true);
    const pipeline = limiter.lane("pipeline");
    const interactive = limiter.lane("interactive");
    const chat = createEvrenClient({ config, logger: log.logger, clock, fetch: ff.fetch, permits: pipeline });
    const speech = createEvrenSpeechClient({
      config: { apiKey: config.apiKey, baseUrl: config.baseUrl, timeoutMs: 60000, model: "voxcpm2" },
      logger: log.logger,
      clock,
      fetch: ff.fetch,
      permits: pipeline,
    });
    const moderator = createEvrenModerator({
      config,
      model: "guard",
      timeoutMs: 60000,
      logger: log.logger,
      clock,
      fetch: ff.fetch,
      permits: interactive,
    });
    const decider = createEvrenDecider({
      config,
      model: "clef",
      timeoutMs: 60000,
      logger: log.logger,
      clock,
      fetch: ff.fetch,
      permits: interactive,
    });

    const calls: Promise<unknown>[] = [];
    for (let i = 0; i < 12; i++) {
      calls.push(chat.complete(req));
      calls.push(speech.synthesize({ text: `Line ${i}.`, voice: "ece" }));
      calls.push(moderator.check(`prompt ${i}`));
      calls.push(decider.decide(`prompt ${i}`));
    }
    const results = await Promise.all(calls);

    expect(results).toHaveLength(48);
    expect(ff.peak()).toBe(8);
    expect(ff.active()).toBe(0);
    expect(limiter.inFlight).toBe(0);
    expect(ff.byPath.get("/v1/chat/completions")).toBe(12);
    expect(ff.byPath.get("/v1/audio/speech")).toBe(12);
    expect(ff.byPath.get("/v1/moderations")).toBe(12);
    expect(ff.byPath.get("/v1/systemone")).toBe(12);
  });

  it("serves a waiting submit-time moderation call before a waiting pipeline chat call", async () => {
    const limiter = new PriorityLimiter(1);
    const held = await limiter.acquire("pipeline");
    const ff = countingFetch();
    const order: string[] = [];
    const tracked: typeof fetch = async (input, init) => {
      order.push(new URL(new Request(input, init).url).pathname);
      return ff.fetch(input, init);
    };
    const log = memoryLogger();
    const clock = new FakeClock(0, true);
    const chat = createEvrenClient({
      config,
      logger: log.logger,
      clock,
      fetch: tracked,
      permits: limiter.lane("pipeline"),
    });
    const moderator = createEvrenModerator({
      config,
      model: "guard",
      timeoutMs: 60000,
      logger: log.logger,
      clock,
      fetch: tracked,
      permits: limiter.lane("interactive"),
    });
    const pendingChat = chat.complete(req);
    await flush();
    const pendingCheck = moderator.check("prompt");
    await flush();
    expect(limiter.waiting("pipeline")).toBe(1);
    expect(limiter.waiting("interactive")).toBe(1);
    held();
    await Promise.all([pendingChat, pendingCheck]);
    expect(order[0]).toBe("/v1/moderations");
    expect(order.slice(1)).toEqual(["/v1/models/test-model", "/v1/chat/completions"]);
  });

  it("releases the permit during a capacity backoff and takes it again before the retry", async () => {
    const limiter = new PriorityLimiter(1);
    const clock = new FakeClock(0);
    const log = memoryLogger();
    const replies = [() => errorResponse(429, "concurrency_limit_exceeded"), () => new Response("ok", { status: 200 })];
    let calls = 0;
    const result = fetchWithCapacityRetry(
      async () => {
        calls++;
        return replies.shift()!();
      },
      {
        endpoint: "t",
        logger: log.logger,
        clock,
        random: () => 0,
        gate: new CapacityGate(),
        permits: limiter.lane("pipeline"),
      },
    );
    await flush();
    expect(calls).toBe(1);
    expect(limiter.inFlight).toBe(0);

    const other = await limiter.acquire("pipeline");
    expect(limiter.inFlight).toBe(1);
    clock.advance(10_000);
    await flush();
    expect(calls).toBe(1);
    expect(limiter.waiting("pipeline")).toBe(1);

    other();
    const res = await result;
    expect(res.status).toBe(200);
    expect(calls).toBe(2);
    expect(limiter.inFlight).toBe(0);
  });

  it("stops waiting for a permit when the call is aborted, without calling EVREN", async () => {
    const limiter = new PriorityLimiter(1);
    const held = await limiter.acquire("pipeline");
    const ff = countingFetch();
    const log = memoryLogger();
    const ctl = new AbortController();
    const chat = createEvrenClient({
      config,
      logger: log.logger,
      clock: new FakeClock(0, true),
      fetch: ff.fetch,
      permits: limiter.lane("pipeline"),
    });
    const pending = chat.complete(req, { signal: ctl.signal });
    await flush();
    expect(limiter.waiting("pipeline")).toBe(1);
    ctl.abort(new Error("cancelled"));
    await expect(pending).rejects.toThrow();
    expect(limiter.waiting()).toBe(0);
    expect(ff.byPath.size).toBe(0);
    held();
    expect(limiter.inFlight).toBe(0);
  });

  it("lets submit-time moderation through the reserved permit while pipeline calls saturate the rest", async () => {
    const limiter = new PriorityLimiter(8, { interactiveReserve: 1 });
    const ff = countingFetch();
    const log = memoryLogger();
    const clock = new FakeClock(0, true);
    const held = await Promise.all(Array.from({ length: 7 }, () => limiter.acquire("pipeline")));
    const chat = createEvrenClient({
      config,
      logger: log.logger,
      clock,
      fetch: ff.fetch,
      permits: limiter.lane("pipeline"),
    });
    const pendingChat = chat.complete(req);
    await flush();
    expect(limiter.waiting("pipeline")).toBe(1);
    const moderator = createEvrenModerator({
      config,
      model: "guard",
      timeoutMs: 60000,
      logger: log.logger,
      clock,
      fetch: ff.fetch,
      permits: limiter.lane("interactive", { maxWaitMs: 50 }),
    });
    expect(await moderator.check("prompt")).toEqual({ status: "passed" });
    expect(limiter.waiting("pipeline")).toBe(1);

    const last = await limiter.acquire("interactive");
    const started = Date.now();
    expect(await moderator.check("prompt")).toEqual({ status: "unavailable", reason: "busy" });
    expect(Date.now() - started).toBeLessThan(5000);
    expect(ff.byPath.get("/v1/moderations")).toBe(1);
    expect(log.lines.some((l) => l.msg === "moderation.busy")).toBe(true);
    expect(limiter.waiting("interactive")).toBe(0);

    last();
    held.forEach((r) => r());
    await expect(pendingChat).resolves.toMatchObject({ content: "Hello" });
    expect(limiter.inFlight).toBe(0);
  });

  it("releases the permit when a streaming chat request answers 429 and retries after the backoff", async () => {
    const limiter = new PriorityLimiter(1);
    const clock = new FakeClock(0);
    const log = memoryLogger();
    const replies = [() => errorResponse(429, "concurrency_limit_exceeded"), () => okStream()];
    let posts = 0;
    const f: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      if (request.method === "GET") return card();
      posts++;
      return replies.shift()!();
    };
    const chat = createEvrenClient({
      config,
      logger: log.logger,
      clock,
      fetch: f,
      random: () => 0,
      permits: limiter.lane("pipeline"),
    });
    const result = chat.complete(req);
    await flush();
    expect(posts).toBe(1);
    expect(limiter.inFlight).toBe(0);
    const other = await limiter.acquire("pipeline");
    other();
    clock.advance(1000);
    await expect(result).resolves.toMatchObject({ content: "Hello" });
    expect(posts).toBe(2);
    expect(limiter.inFlight).toBe(0);
  });

  it("tells the caller when the chat call waits for a permit and when it starts", async () => {
    const limiter = new PriorityLimiter(1);
    const held = await limiter.acquire("pipeline");
    const ff = countingFetch();
    const log = memoryLogger();
    const events: string[] = [];
    const chat = createEvrenClient({
      config,
      logger: log.logger,
      clock: new FakeClock(0, true),
      fetch: ff.fetch,
      permits: limiter.lane("pipeline"),
    });
    const result = chat.complete(req, {
      onPermitWait: () => events.push("wait"),
      onStart: () => events.push("start"),
    });
    await flush();
    expect(events).toEqual(["wait"]);
    held();
    await result;
    expect(events).toEqual(["wait", "start"]);
  });

  it("re-checks the shared cooldown after the permit is granted and gives the permit back while it sleeps", async () => {
    const limiter = new PriorityLimiter(1);
    const clock = new FakeClock(0);
    const log = memoryLogger();
    const gate = new CapacityGate();
    const aReplies = [() => errorResponse(429, "concurrency_limit_exceeded"), () => new Response("a")];
    let bCalls = 0;
    const deps = { endpoint: "t", logger: log.logger, clock, random: () => 0, gate, permits: limiter.lane("pipeline") };
    const a = fetchWithCapacityRetry(async () => aReplies.shift()!(), deps);
    const b = fetchWithCapacityRetry(async () => {
      bCalls++;
      return new Response("b");
    }, deps);
    await flush();
    expect(bCalls).toBe(0);
    expect(limiter.inFlight).toBe(0);
    expect(gate.remainingMs(clock.now())).toBeGreaterThan(0);
    clock.advance(1000);
    await flush();
    clock.advance(1000);
    expect(await (await a).text()).toBe("a");
    expect(await (await b).text()).toBe("b");
    expect(bCalls).toBe(1);
    expect(limiter.inFlight).toBe(0);
  });
});
