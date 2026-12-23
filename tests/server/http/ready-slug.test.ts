import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { JobStatus } from "../../../src/core/ports";
import type { StoredJob } from "../../../src/core/ports/job-store";
import { createApp } from "../../../src/server/http/app";
import type { JobResponse, JobSnapshotStatus } from "../../../src/shared/contracts";
import { withTestAuth } from "../pipeline/helpers";
import { Hold, holdLlm, makeRig, until, type Booted, type Rig } from "../phase3/support";
import { boot5, seed, signUp } from "../phase5/support";

let rig: Rig;
beforeEach(async () => {
  rig = await makeRig();
});
afterEach(() => rig.cleanup());

const PROMPT_TEXT = "Fotosentez nasil calisir?";

function events(text: string): JobResponse["job"][] {
  return text
    .split("\n")
    .filter((l) => l.startsWith("data: "))
    .map((l) => (JSON.parse(l.slice(6)) as JobResponse).job);
}

async function slugOf(b: Booted, id: string): Promise<string> {
  const row = await b.c.jobStore.get(id);
  if (!row) throw new Error("job row missing");
  return row.slug;
}

describe("the ready payload carries the explainer slug", () => {
  it("SSE: a live stream ends with a ready event that has the job's own slug, earlier events have none", async () => {
    const hold = new Hold();
    const base = await boot5(rig);
    const b = await boot5(rig, {}, { llmFactory: holdLlm(base.c, hold) });
    const id = (await b.post()).json.job?.id as string;
    await until(() => b.c.repository.get(id)?.status === "llm", "the job to reach the LLM");
    const res = await b.req(`/api/jobs/${id}/events`);
    expect(res.status).toBe(200);
    hold.open();
    const all = events(await res.text());
    const last = all[all.length - 1];
    expect(last?.status).toBe("ready");
    expect(last?.slug).toBe(await slugOf(b, id));
    expect(all.filter((j) => j.status === "ready")).toHaveLength(1);
    for (const j of all.slice(0, -1)) expect(j.slug).toBeUndefined();
  });

  it("SSE: a stream opened on an already ready in-memory job sends one ready event with the slug", async () => {
    const b = await boot5(rig);
    const id = (await b.post()).json.job?.id as string;
    await b.finish(id);
    expect(b.c.repository.get(id)?.status).toBe("ready");
    const all = events(await (await b.req(`/api/jobs/${id}/events`)).text());
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ id, status: "ready", slug: await slugOf(b, id) });
  });

  it("GET /api/jobs/:id: an in-memory ready job includes its slug, a running one does not", async () => {
    const hold = new Hold();
    const base = await boot5(rig);
    const b = await boot5(rig, {}, { llmFactory: holdLlm(base.c, hold) });
    const id = (await b.post()).json.job?.id as string;
    await until(() => b.c.repository.get(id)?.status === "llm", "the job to reach the LLM");
    const running = (await (await b.req(`/api/jobs/${id}`)).json()) as JobResponse;
    expect(running.job.slug).toBeUndefined();
    hold.open();
    await b.finish(id);
    expect(b.c.repository.get(id)).toBeDefined();
    const ready = (await (await b.req(`/api/jobs/${id}`)).json()) as JobResponse;
    expect(ready.job).toMatchObject({ id, status: "ready", slug: await slugOf(b, id) });
  });

  it("GET /api/jobs/:id: a ready job read back from the database after a restart includes its slug", async () => {
    const before = await boot5(rig);
    const id = (await before.post()).json.job?.id as string;
    await before.finish(id);
    await before.c.orchestrator.drain();
    const after = await boot5(rig);
    expect(after.c.repository.get(id)).toBeUndefined();
    const body = (await (await after.req(`/api/jobs/${id}`)).json()) as JobResponse;
    expect(body.job.slug).toBe(await slugOf(after, id));
  });

  it("cache hit: the POST response carries the cached explainer's slug", async () => {
    const b = await boot5(rig);
    const src = await seed(b, { prompt: PROMPT_TEXT, voice: "ece", files: true });
    const r = await b.post({ prompt: PROMPT_TEXT, language: "tr" });
    expect(r.json.cacheMode).toBe("hit");
    expect(r.json.slug).toBe(src.slug);
  });

  it("cache voice: once ready, GET and SSE carry the new job's own slug, not the source's", async () => {
    const b = await boot5(rig);
    const srcId = (await b.post({ prompt: PROMPT_TEXT, language: "tr" })).json.job?.id as string;
    await b.finish(srcId);
    await b.c.orchestrator.drain();
    const src = { slug: await slugOf(b, srcId) };
    const r = await b.post({ prompt: PROMPT_TEXT, language: "tr", voice: "kaan" });
    expect(r.json.cacheMode).toBe("voice");
    const id = r.json.job?.id as string;
    expect((await b.finish(id)).status).toBe("ready");
    const own = await slugOf(b, id);
    expect(own).not.toBe(src.slug);
    const got = (await (await b.req(`/api/jobs/${id}`)).json()) as JobResponse;
    expect(got.job.slug).toBe(own);
    const sse = events(await (await b.req(`/api/jobs/${id}/events`)).text());
    expect(sse[sse.length - 1]).toMatchObject({ status: "ready", slug: own });
  });
});

type Step = "pass" | "throw" | { gate: Promise<void> };

function scriptStoreGets(b: Booted, plan: Step[]): { calls: () => number } {
  const original = b.c.jobStore.get.bind(b.c.jobStore);
  let calls = 0;
  b.c.jobStore.get = async (id: string): Promise<StoredJob | null> => {
    const step = plan[calls++] ?? "pass";
    if (step === "throw") throw new Error("store unavailable");
    if (step !== "pass") await step.gate;
    return original(id);
  };
  return { calls: () => calls };
}

async function readyJob(b: Booted): Promise<string> {
  const id = (await b.post()).json.job?.id as string;
  expect((await b.finish(id)).status).toBe("ready");
  expect(b.c.repository.get(id)?.status).toBe("ready");
  return id;
}

describe("the ready slug lookup is robust", () => {
  it("the shared job status union matches the core one", () => {
    type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
    const same: Same<JobStatus, JobSnapshotStatus> = true;
    expect(same).toBe(true);
  });

  it("GET: a failing store lookup still answers 200 without a slug and logs a warning without the prompt", async () => {
    const b = await boot5(rig);
    const id = await readyJob(b);
    const store = scriptStoreGets(b, ["pass", "throw"]);
    const res = await b.req(`/api/jobs/${id}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as JobResponse;
    expect(body.job).toMatchObject({ id, status: "ready" });
    expect(body.job.slug).toBeUndefined();
    expect(store.calls()).toBe(2);
    const warn = b.logs.find((l) => l.includes("job.ready_lookup_failed"));
    expect(warn).toBeDefined();
    expect(warn).toContain(id);
    expect(warn).not.toContain("Fotosentez");
  });

  it("SSE: a failing store lookup still sends exactly one ready event and closes", async () => {
    const b = await boot5(rig);
    const id = await readyJob(b);
    const store = scriptStoreGets(b, ["pass", "throw"]);
    const all = events(await (await b.req(`/api/jobs/${id}/events`)).text());
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ id, status: "ready" });
    expect(all[0]?.slug).toBeUndefined();
    expect(store.calls()).toBe(2);
  });

  it("SSE: a stream aborted during the slug lookup releases its connection slot", async () => {
    const b = await boot5(rig);
    const id = await readyJob(b);
    const app = createApp({
      getContainer: () => b.c,
      logger: b.c.logger,
      sse: { keepAliveMs: 60_000, maxConnections: 1 },
    });
    let open = (): void => {};
    const gate = new Promise<void>((r) => {
      open = r;
    });
    const slug = await slugOf(b, id);
    const store = scriptStoreGets(b, ["pass", "pass", { gate }]);
    const abort = new AbortController();
    const first = await app.request(`/api/jobs/${id}/events`, withTestAuth({ signal: abort.signal }));
    expect(first.status).toBe(200);
    const blocked = await app.request(`/api/jobs/${id}/events`, withTestAuth());
    expect(blocked.status).toBe(429);
    await blocked.text();
    abort.abort();
    const second = await app.request(`/api/jobs/${id}/events`, withTestAuth());
    expect(second.status).toBe(200);
    const all = events(await second.text());
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ id, status: "ready", slug });
    expect(store.calls()).toBe(8);
    open();
  });

  it("a non-owner gets 404 on GET and SSE for a ready job", async () => {
    const b = await boot5(rig);
    const id = await readyJob(b);
    const other = await signUp(b, "someone-else");
    const got = await b.req(`/api/jobs/${id}`, { headers: other });
    expect(got.status).toBe(404);
    expect(JSON.stringify(await got.json())).not.toContain(await slugOf(b, id));
    const sse = await b.req(`/api/jobs/${id}/events`, { headers: other });
    expect(sse.status).toBe(404);
    expect(await sse.text()).not.toContain(await slugOf(b, id));
  });
});
