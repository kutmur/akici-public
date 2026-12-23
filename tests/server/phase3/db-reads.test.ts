import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { VoiceManifest } from "../../../src/timeline/voice";
import { makeRig, newJobId, type Booted, type Rig } from "./support";

let rig: Rig;
let id: string;
let after: Booted;
beforeEach(async () => {
  rig = await makeRig();
  const before = await rig.boot();
  const res = await before.post();
  id = res.json.job!.id;
  await before.finish(id);
  await before.c.orchestrator.drain();

  after = await rig.boot();
  expect(after.c.repository.get(id)).toBeUndefined();
});
afterEach(() => rig.cleanup());

describe("reads from the database after a restart", () => {
  it("GET /api/jobs/:id returns the ready job without its storage details", async () => {
    const res = await after.req(`/api/jobs/${id}`);
    expect(res.status).toBe(200);
    const { job } = (await res.json()) as { job: Record<string, unknown> };
    expect(job).toMatchObject({ id, status: "ready", input: { language: "tr" } });
    expect((job.result as { name: string }).name).toBeTruthy();
    expect(job).not.toHaveProperty("artifactPrefix");
    expect(job).not.toHaveProperty("quotaKind");
  });

  it("GET /artifacts returns storage URLs that serve the explainer and a resolvable manifest", async () => {
    const res = await after.req(`/api/jobs/${id}/artifacts`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { explainerUrl: string; manifestUrl: string; title?: string };
    expect(body.explainerUrl).toBe(`/files/jobs/${id}/explainer.xml`);
    expect(body.manifestUrl).toBe(`/files/jobs/${id}/voice-manifest.json`);
    expect(body.title).toBeTruthy();

    const xml = await after.req(body.explainerUrl);
    expect(xml.status).toBe(200);
    expect(xml.headers.get("content-type")).toContain("xml");
    expect(await xml.text()).toContain("<");

    const manifestRes = await after.req(body.manifestUrl);
    expect(manifestRes.status).toBe(200);
    const manifest = (await manifestRes.json()) as VoiceManifest;
    const entries = Object.values(manifest.entries);
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) {
      expect(entry.audio).toMatch(/^\/files\/voice\/.+\.wav$/);
      const audio = await after.req(entry.audio);
      expect(audio.status, entry.audio).toBe(200);
      expect(audio.headers.get("content-type")).toBe("audio/wav");
      expect((await audio.arrayBuffer()).byteLength).toBeGreaterThan(44);
      expect(rig.publicKeys("voice/")).toContain(entry.audio.replace("/files/", ""));
    }
  });

  it("GET /result reads the explainer from storage", async () => {
    const res = await after.req(`/api/jobs/${id}/result`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/xml");
    const onDisk = readFileSync(join(rig.storageDir, "private", "jobs", id, "explainer.xml"), "utf8");
    expect(await res.text()).toBe(onDisk);
  });

  it("GET /result answers 404 when the storage object is gone", async () => {
    await after.c.storage.deletePrefix(`jobs/${id}/`, "public");
    await after.c.storage.deletePrefix(`jobs/${id}/`, "private");
    const res = await after.req(`/api/jobs/${id}/result`);
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("NOT_FOUND");
  });

  it("GET /events sends one snapshot of the ready job and closes the stream", async () => {
    const res = await after.req(`/api/jobs/${id}/events`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const text = await res.text();
    expect(text.match(/^event: job$/gm)).toHaveLength(1);
    const data = text.split("\n").find((l) => l.startsWith("data: "));
    expect(JSON.parse(data!.slice(6))).toMatchObject({ job: { id, status: "ready" } });
  });

  it("GET /api/anlatimlar lists the ready job", async () => {
    const res = await after.req("/api/anlatimlar");
    expect(res.status).toBe(200);
    const { anlatimlar } = (await res.json()) as {
      anlatimlar: Array<{ slug: string; title: string; durationS: number }>;
    };
    expect(anlatimlar.map((a) => a.slug)).toEqual([(await after.c.jobStore.get(id))?.slug]);
    expect(Object.keys(anlatimlar[0] ?? {}).sort()).toEqual(["createdAt", "durationS", "slug", "title"]);
    expect(anlatimlar[0]?.title).toBeTruthy();
    expect(anlatimlar[0]?.durationS).toBeGreaterThan(0);
  });

  it("answers 404 for unknown or malformed ids on every read route without database errors", async () => {
    const ids = [newJobId(), "nope", "..%2Fetc%2Fpasswd", "x".repeat(400), "%00", "%E0%A4%A"];
    for (const bad of ids) {
      for (const suffix of ["", "/result", "/artifacts", "/events"]) {
        const res = await after.req(`/api/jobs/${bad}${suffix}`);
        expect(res.status, `${bad}${suffix}`).toBe(404);
      }
    }
    expect(after.logs.some((l) => l.includes("Unhandled API error"))).toBe(false);
    expect(await after.c.dbHealthy()).toBe(true);
  });
});
