import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeRig, type Rig } from "../phase3/support";

let rig: Rig;
beforeEach(async () => {
  rig = await makeRig();
});
afterEach(() => rig.cleanup());

describe("public artifacts", () => {
  it("never embed the raw user prompt (it lives only in the database)", async () => {
    const b = await rig.boot();
    const prompt = "ZQX-unique-private-prompt-9137 ile ilgili bir sey anlat";
    const res = await b.post({ prompt, language: "tr" });
    expect(res.status).toBe(202);
    const id = res.json.job!.id;
    await b.finish(id);
    await b.c.orchestrator.drain();

    const keys = rig.publicKeys(`jobs/${id}/`);
    expect(keys).toEqual(expect.arrayContaining([`jobs/${id}/explainer.xml`, `jobs/${id}/voice-manifest.json`]));
    for (const key of rig.publicKeys("")) {
      const bytes = readFileSync(join(rig.storageDir, "public", key));
      expect(bytes.includes("ZQX-unique-private-prompt-9137"), key).toBe(false);
    }

    const xml = await (await b.req(`/api/jobs/${id}/result`)).text();
    expect(xml).not.toContain("ZQX-unique-private-prompt-9137");

    const listRes = await b.req("/api/anlatimlar");
    const listText = await listRes.text();
    expect(listText).toContain((await b.c.jobStore.get(id))?.slug);
    expect(listText).not.toContain("ZQX-unique-private-prompt-9137");

    const manifest = readFileSync(join(rig.storageDir, "public", `jobs/${id}/voice-manifest.json`), "utf8");
    expect(manifest).not.toContain("ZQX-unique-private-prompt-9137");

    expect((await b.c.jobStore.get(id))?.input.prompt).toBe(prompt);
  });
});
