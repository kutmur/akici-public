import { expect, test, type Frame } from "@playwright/test";
import { buildSceneHostDocument, SCENE_FRAME_PATH } from "../../src/player/scene-runtime";
import { expectPlayerLoaded, signInFast, uniqueUser } from "./fixtures";

async function configErrorCount(frames: Frame[]): Promise<number> {
  let total = 0;
  for (const frame of frames) total += await frame.getByTestId("config-error").count();
  return total;
}

test("the scene host document is served through the client port with the scene CSP", async ({ request }) => {
  const res = await request.get(SCENE_FRAME_PATH);
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toContain("text/html");
  const csp = res.headers()["content-security-policy"] ?? "";
  expect(csp).toContain("default-src 'none'");
  expect(csp).toContain("connect-src 'none'");
  expect(csp).toContain("script-src 'unsafe-inline';");
  const body = await res.text();
  expect(body).toBe(buildSceneHostDocument());
  expect(body).not.toContain("/@vite/client");
  expect(body).not.toContain('id="root"');
});

test("api, health and files routes reach the server through the proxy", async ({ request }) => {
  const config = await request.get("/api/config");
  expect(config.status()).toBe(200);
  expect(((await config.json()) as { termsVersion: string }).termsVersion).toBeTruthy();
  const health = await request.get("/healthz");
  expect(health.status()).toBe(200);
  expect(((await health.json()) as { ok: boolean }).ok).toBe(true);
  const missing = await request.get("/files/does-not-exist.txt");
  expect(missing.status()).toBe(404);
  expect(missing.headers()["content-type"]).toContain("application/json");
});

test("a fake job completes, plays, and the scene renders without a config error", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/");
  await page.waitForLoadState("networkidle", { timeout: 60_000 });
  await signInFast(page, uniqueUser("dev"));
  await page.getByTestId("prompt-input").fill("Hash tabloları nasıl çalışır?");
  await page.getByTestId("submit-button").click();
  const play = page.getByRole("link", { name: /^(Oynat|Play)$/ });
  await expect(play).toBeVisible({ timeout: 45_000 });
  await play.click();
  await page.waitForURL(/\/a\/[A-Za-z0-9_-]+$/);
  await expectPlayerLoaded(page);
  await expect
    .poll(() => page.frames().some((f) => new URL(f.url()).pathname === SCENE_FRAME_PATH), { timeout: 30_000 })
    .toBe(true);
  expect(await configErrorCount(page.frames())).toBe(0);
  await expect(page.getByTestId("config-error")).toHaveCount(0);
});
