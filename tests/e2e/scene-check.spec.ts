import { expect, test } from "@playwright/test";
import { adminHeaders } from "./fixtures";
import { PlaywrightSceneChecker } from "../../src/server/pipeline/stages/scene-checker";

test("PlaywrightSceneChecker finds no problems in a finished fake job", async ({ request, baseURL }) => {
  const headers = { ...adminHeaders, "x-turnstile-token": "fake-ok" };
  const config = (await (await request.get("/api/config")).json()) as { termsVersion: string };
  await request.post("/api/terms/accept", {
    headers,
    data: { version: config.termsVersion, termsAccepted: true, crossBorderConsent: true, adult: true },
  });
  const created = await request.post("/api/jobs", {
    headers,
    data: { prompt: "Hash tabloları nasıl çalışır?", language: "tr" },
  });
  expect(created.status()).toBe(202);
  const { job } = await created.json();

  await expect
    .poll(async () => (await (await request.get(`/api/jobs/${job.id}`, { headers })).json()).job.status, {
      timeout: 60_000,
    })
    .toBe("ready");

  const problems = await new PlaywrightSceneChecker({ baseUrl: baseURL! }).check(job.id);
  expect(problems).toEqual([]);
});
