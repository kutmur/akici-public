import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { jobs } from "../../../src/server/db/schema";
import { makeRig, type Booted, type Rig } from "../phase3/support";

let rig: Rig;
beforeEach(async () => {
  rig = await makeRig();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rig.cleanup();
});

async function readyWithoutPrefix(): Promise<{ b: Booted; id: string }> {
  const b = await rig.boot({ AKICI_PROMPT_CACHE: "0" });
  const r = await b.post({ prompt: "Gokkusagi nasil olusur?", language: "tr" });
  expect(r.status).toBe(202);
  const id = r.json.job!.id;
  expect((await b.finish(id)).status).toBe("ready");
  await b.c.orchestrator.drain();
  await rig.db.db.update(jobs).set({ artifactPrefix: null }).where(eq(jobs.id, id));
  expect((await b.c.jobStore.get(id))?.artifactPrefix ?? null).toBeNull();
  return { b, id };
}

describe("GET /api/jobs/:id/artifacts without a stored prefix", () => {
  it("answers 409 NOT_READY in production", async () => {
    const { b, id } = await readyWithoutPrefix();
    vi.stubEnv("NODE_ENV", "production");
    const res = await b.req(`/api/jobs/${id}/artifacts`);
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error?: { code?: string; message?: string } };
    expect(body.error).toMatchObject({ code: "NOT_READY", message: "Job artifacts are not available." });
  });

  it("keeps the local result fallback outside production", async () => {
    const { b, id } = await readyWithoutPrefix();
    vi.stubEnv("NODE_ENV", "test");
    const res = await b.req(`/api/jobs/${id}/artifacts`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      explainerUrl: `/api/jobs/${id}/result`,
      manifestUrl: "/voice/manifest.json",
    });
  });
});
