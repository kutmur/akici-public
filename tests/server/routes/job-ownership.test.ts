import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Job } from "../../../src/core/ports";
import { Hold, holdLlm, makeRig, PROMPT, until, type Booted, type Rig } from "../phase3/support";

let rig: Rig;
const holds: Hold[] = [];
beforeEach(async () => {
  rig = await makeRig();
});
afterEach(async () => {
  holds.splice(0).forEach((h) => h.open());
  await rig.cleanup();
});

const ALICE = { authorization: "Bearer fake:tester" };
const BOB = { authorization: "Bearer fake:bob" };
const ANON = { authorization: "" };

async function signUp(b: Booted, id: string): Promise<void> {
  await b.c.users.upsertFromAuth({ id, email: `${id}@fake.local` });
  await b.c.users.acceptTerms(id, b.c.auth.termsVersion);
}

async function boot(parked = false): Promise<Booted> {
  const hold = new Hold();
  holds.push(hold);
  const base = await rig.boot();
  const b = parked ? await rig.boot({}, { llmFactory: holdLlm(base.c, hold) }) : base;
  await signUp(b, "bob");
  return b;
}

const get = (b: Booted, path: string, headers: Record<string, string>) => b.req(path, { headers });
const post = (b: Booted, path: string, headers: Record<string, string>) => b.req(path, { method: "POST", headers });

describe("job reads are owner-only", () => {
  it("answers the owner 200 and anyone else 404 on GET /api/jobs/:id and /events", async () => {
    const b = await boot();
    const id = (await b.post(PROMPT)).json.job!.id;
    await b.finish(id);
    expect((await get(b, `/api/jobs/${id}`, ALICE)).status).toBe(200);
    expect((await get(b, `/api/jobs/${id}/events`, ALICE)).status).toBe(200);
    for (const headers of [BOB, ANON]) {
      const res = await get(b, `/api/jobs/${id}`, headers);
      expect(res.status).toBe(404);
      expect(await res.text()).not.toContain(PROMPT.prompt);
      expect((await get(b, `/api/jobs/${id}/events`, headers)).status).toBe(404);
    }

    const missing = await get(b, "/api/jobs/00000000-0000-4000-8000-000000000000", BOB);
    expect(missing.status).toBe(404);
  });

  it("accepts the __session cookie (what EventSource sends) for the owner only", async () => {
    const b = await boot();
    const id = (await b.post(PROMPT)).json.job!.id;
    await b.finish(id);
    const cookie = (user: string) => ({ authorization: "", cookie: `__session=fake:${user}` });
    expect((await get(b, `/api/jobs/${id}/events`, cookie("tester"))).status).toBe(200);
    expect((await get(b, `/api/jobs/${id}/events`, cookie("bob"))).status).toBe(404);
    expect((await get(b, `/api/jobs/${id}`, cookie("tester"))).status).toBe(200);
  });

  it("keeps /result and /artifacts public", async () => {
    const b = await boot();
    const id = (await b.post(PROMPT)).json.job!.id;
    await b.finish(id);
    await b.c.orchestrator.drain();
    expect((await get(b, `/api/jobs/${id}/result`, ANON)).status).toBe(200);
    expect((await get(b, `/api/jobs/${id}/artifacts`, ANON)).status).toBe(200);
  });

  it("keeps a job without an owner (legacy row) readable by anyone", async () => {
    const b = await boot();
    const job: Job = b.c.orchestrator.submit({ prompt: "Legacy prompt", language: "en" }, { quotaKind: "system" });
    await b.finish(job.id);
    await b.c.orchestrator.drain();
    expect((await get(b, `/api/jobs/${job.id}`, ANON)).status).toBe(200);
    expect((await get(b, `/api/jobs/${job.id}`, BOB)).status).toBe(200);
  });
});

describe("cancel and delete need the owner", () => {
  it("404 (uniform) for anonymous and other users, 202/204 for the owner", async () => {
    const b = await boot(true);
    const id = (await b.post(PROMPT)).json.job!.id;
    await until(() => b.c.repository.get(id)?.status === "llm", "the job to reach the LLM");

    const unknown = await post(b, "/api/jobs/00000000-0000-4000-8000-000000000000/cancel", BOB);
    expect(unknown.status).toBe(404);
    for (const headers of [ANON, BOB]) {
      const res = await post(b, `/api/jobs/${id}/cancel`, headers);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual(await unknown.clone().json());
      expect((await b.req(`/api/jobs/${id}`, { method: "DELETE", headers })).status).toBe(404);
    }
    expect(b.c.repository.get(id)?.status).toBe("llm");

    expect((await post(b, `/api/jobs/${id}/cancel`, ALICE)).status).toBe(202);
    expect((await b.finish(id)).error?.code).toBe("cancelled");
  });

  it("DELETE by the owner is 204", async () => {
    const b = await boot(true);
    const id = (await b.post(PROMPT)).json.job!.id;
    await until(() => b.c.repository.get(id)?.status === "llm", "the job to reach the LLM");
    expect((await b.req(`/api/jobs/${id}`, { method: "DELETE", headers: ALICE })).status).toBe(204);
    await b.finish(id);
  });

  it("a legacy job without an owner: 401 for anonymous, 404 for a signed-in user", async () => {
    const b = await boot();
    const job: Job = b.c.orchestrator.submit({ prompt: "Legacy prompt", language: "en" }, { quotaKind: "system" });
    await b.finish(job.id);
    await b.c.orchestrator.drain();
    expect((await post(b, `/api/jobs/${job.id}/cancel`, ANON)).status).toBe(401);
    expect((await b.req(`/api/jobs/${job.id}`, { method: "DELETE", headers: ANON })).status).toBe(401);
    expect((await post(b, `/api/jobs/${job.id}/cancel`, BOB)).status).toBe(404);
  });

  it("an unknown job is 404 for everyone", async () => {
    const b = await boot();
    expect((await post(b, "/api/jobs/00000000-0000-4000-8000-000000000000/cancel", BOB)).status).toBe(404);
  });
});
