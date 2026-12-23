import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Hold, holdLlm, makeRig, until, type Rig } from "../phase3/support";
import { boot5, seed, signUp } from "./support";

let rig: Rig;
beforeEach(async () => {
  rig = await makeRig();
});
afterEach(() => rig.cleanup());

const del = (
  b: { req: (p: string, i?: RequestInit) => Promise<Response> },
  id: string,
  h: Record<string, string> = {},
) => b.req(`/api/jobs/${id}`, { method: "DELETE", headers: h });

describe("DELETE /api/jobs/:id", () => {
  it("cancels a running job (204)", async () => {
    const hold = new Hold();
    const base = await boot5(rig);
    const b = await boot5(rig, {}, { llmFactory: holdLlm(base.c, hold) });
    const id = (await b.post()).json.job?.id as string;
    await until(() => b.c.repository.get(id)?.status === "llm", "the job to reach the LLM");
    expect((await del(b, id)).status).toBe(204);
    expect((await b.finish(id)).error?.code).toBe("cancelled");
    hold.open();
  });

  it("soft-deletes a finished job, removes its files and keeps shared voice/ audio", async () => {
    const b = await boot5(rig);
    const job = await seed(b, { files: true });
    await b.c.storage.put("voice/shared.mp3", new Uint8Array([1]), { contentType: "audio/mpeg", visibility: "public" });
    expect(rig.privateKeys(`jobs/${job.id}/`).length).toBe(2);
    expect((await del(b, job.id)).status).toBe(204);
    expect(rig.publicKeys(`jobs/${job.id}/`)).toEqual([]);
    expect(rig.privateKeys(`jobs/${job.id}/`)).toEqual([]);
    expect(rig.publicKeys("voice/")).toContain("voice/shared.mp3");
    expect((await b.c.jobStore.get(job.id))?.deletedAt).not.toBeNull();

    for (const path of [`/api/jobs/${job.id}/result`, `/api/jobs/${job.id}/artifacts`, `/api/a/${job.slug}`]) {
      expect((await b.req(path)).status, path).toBe(404);
    }
    const gallery = (await (await b.req("/api/gallery")).json()) as { items: Array<{ slug: string }> };
    expect(gallery.items.map((i) => i.slug)).not.toContain(job.slug);
    const legacy = await (await b.req("/api/anlatimlar")).text();
    expect(legacy).not.toContain(job.id);
    expect((await del(b, job.id)).status).toBe(404);
  });

  it("others and anonymous callers get 404 and nothing is deleted", async () => {
    const b = await boot5(rig);
    const job = await seed(b, { files: true });
    const eve = await signUp(b, "eve");
    expect((await del(b, job.id, eve)).status).toBe(404);
    expect((await del(b, job.id, { authorization: "" })).status).toBe(404);
    expect((await b.c.jobStore.get(job.id))?.deletedAt).toBeNull();
    expect(rig.privateKeys(`jobs/${job.id}/`).length).toBe(2);
  });
});
