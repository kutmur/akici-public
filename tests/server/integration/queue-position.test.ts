import { afterEach, describe, expect, it } from "vitest";
import { TEST_USER, testHeaders, withTestAuth } from "../pipeline/helpers";
import { Gate, startHarness, until, type Harness } from "./harness";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

interface SseJob {
  id: string;
  status: string;
  queuePosition?: number;
}

function eventReader(res: Response) {
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = "";
  const jobs: SseJob[] = [];
  let done = false;
  const pump = (async () => {
    for (;;) {
      const { done: end, value } = await reader.read();
      if (end) break;
      buf += dec.decode(value, { stream: true });
      let cut: number;
      while ((cut = buf.indexOf("\n\n")) >= 0) {
        const block = buf.slice(0, cut);
        buf = buf.slice(cut + 2);
        const data = block.split("\n").find((l) => l.startsWith("data: "));
        if (block.startsWith("event: job") && data) jobs.push((JSON.parse(data.slice(6)) as { job: SseJob }).job);
      }
    }
    done = true;
  })();
  return { jobs, finished: () => done, pump, cancel: () => reader.cancel() };
}

describe("queue position over SSE", () => {
  it("sends queuePosition while a job waits and drops it once the job starts", async () => {
    const gates: Gate[] = [];
    h = await startHarness({ QUOTA_DAILY: "10", ADMIN_USER_IDS: TEST_USER }, (base) => ({
      maxConcurrent: 1,
      maxQueued: 5,
      llmFactory: (rt, cost) => {
        const g = new Gate(base.llmFactory(rt, cost));
        gates.push(g);
        return g;
      },
    }));
    const hh = h;
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const res = await hh.post({ prompt: `Fotosentez nasil calisir ${i}?`, language: "tr" });
      expect(res.status).toBe(202);
      ids.push(res.json.job!.id);
    }
    const third = ids[2]!;
    const created = JSON.parse((await hh.get(`/api/jobs/${third}`)).text) as { job: SseJob };
    expect(created.job).toMatchObject({ status: "queued", queuePosition: 2 });

    const res = await fetch(`${hh.base}/api/jobs/${third}/events`, withTestAuth());
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const sse = eventReader(res);
    await until(() => sse.jobs.length >= 1, "the first event");
    expect(sse.jobs[0]).toMatchObject({ status: "queued", queuePosition: 2 });

    const releaseNext = async (n: number) => {
      await until(() => (gates[n]?.waiters.length ?? 0) > 0, `the LLM call of job ${n + 1}`);
      gates[n]!.releaseAll();
    };
    await releaseNext(0);
    await until(() => sse.jobs.some((j) => j.queuePosition === 1), "position 1");
    await releaseNext(1);
    await until(() => sse.jobs.some((j) => j.status !== "queued"), "the job to start");
    await releaseNext(2);
    await until(sse.finished, "the stream to close");

    const positions = sse.jobs.filter((j) => j.status === "queued").map((j) => j.queuePosition);
    expect(positions).toEqual([2, 1]);
    expect(sse.jobs.filter((j) => j.status !== "queued").every((j) => j.queuePosition === undefined)).toBe(true);
    expect(sse.jobs.at(-1)?.status).toBe("ready");
  });

  it("removes the queue listener when the client disconnects and once the job is running", async () => {
    const gates: Gate[] = [];
    h = await startHarness({ QUOTA_DAILY: "10", ADMIN_USER_IDS: TEST_USER }, (base) => ({
      maxConcurrent: 1,
      maxQueued: 5,
      llmFactory: (rt, cost) => {
        const g = new Gate(base.llmFactory(rt, cost));
        gates.push(g);
        return g;
      },
    }));
    const hh = h;
    const orchestrator = hh.c.orchestrator;
    const subscribe = orchestrator.onQueueChange.bind(orchestrator);
    let listeners = 0;
    orchestrator.onQueueChange = (fn) => {
      listeners++;
      const off = subscribe(fn);
      let done = false;
      return () => {
        if (!done) listeners--;
        done = true;
        off();
      };
    };
    const ids: string[] = [];
    for (let i = 0; i < 2; i++) {
      const res = await hh.post({ prompt: `Kara delik ${i} nasil olusur?`, language: "tr" });
      ids.push(res.json.job!.id);
    }
    const queued = ids[1]!;

    const ctl = new AbortController();
    const first = await fetch(`${hh.base}/api/jobs/${queued}/events`, withTestAuth({ signal: ctl.signal }));
    const dropped = eventReader(first);
    await until(() => dropped.jobs.length >= 1 && listeners === 1, "the queue listener");
    ctl.abort();
    await dropped.pump.catch(() => undefined);
    await until(() => listeners === 0, "the listener to be removed after disconnect");

    const res = await fetch(`${hh.base}/api/jobs/${queued}/events`, withTestAuth());
    const sse = eventReader(res);
    await until(() => sse.jobs.length >= 1 && listeners === 1, "the second queue listener");
    await until(() => (gates[0]?.waiters.length ?? 0) > 0, "the first LLM call");
    gates[0]!.releaseAll();
    await until(() => sse.jobs.some((j) => j.status !== "queued"), "the queued job to start");
    expect(listeners).toBe(0);
    expect(sse.finished()).toBe(false);
    await until(() => (gates[1]?.waiters.length ?? 0) > 0, "the second LLM call");
    gates[1]!.releaseAll();
    await until(sse.finished, "the stream to close");
    expect(listeners).toBe(0);
  });

  it("answers 404 without a queue position to a user who does not own the queued job", async () => {
    const gates: Gate[] = [];
    h = await startHarness({ QUOTA_DAILY: "10", ADMIN_USER_IDS: TEST_USER }, (base) => ({
      maxConcurrent: 1,
      maxQueued: 5,
      llmFactory: (rt, cost) => {
        const g = new Gate(base.llmFactory(rt, cost));
        gates.push(g);
        return g;
      },
    }));
    const hh = h;
    const ids: string[] = [];
    for (let i = 0; i < 2; i++) {
      const res = await hh.post({ prompt: `Gokkusagi ${i} nasil olusur?`, language: "tr" });
      ids.push(res.json.job!.id);
    }
    const queued = ids[1]!;
    const stranger = testHeaders("someone-else");
    const get = await fetch(`${hh.base}/api/jobs/${queued}`, { headers: stranger });
    const getText = await get.text();
    expect(get.status).toBe(404);
    expect(getText).not.toContain("queuePosition");
    const events = await fetch(`${hh.base}/api/jobs/${queued}/events`, { headers: stranger });
    const eventsText = await events.text();
    expect(events.status).toBe(404);
    expect(eventsText).not.toContain("queuePosition");
    const owner = JSON.parse((await hh.get(`/api/jobs/${queued}`)).text) as { job: SseJob };
    expect(owner.job.queuePosition).toBe(1);

    for (let n = 0; n < 2; n++) {
      await until(() => (gates[n]?.waiters.length ?? 0) > 0, `LLM call ${n + 1}`);
      gates[n]!.releaseAll();
    }
    await hh.finish(queued);
  });
});
