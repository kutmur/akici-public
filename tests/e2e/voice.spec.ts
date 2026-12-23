import { expect, test } from "@playwright/test";
import { expectPlayerLoaded, signInFast, uniqueUser } from "./fixtures";

test("pick a voice, preview it, generate with it and see it everywhere", async ({ page }) => {
  await signInFast(page, uniqueUser("voice"));
  const select = page.getByTestId("voice-select");
  await expect(select).toBeVisible();
  await select.click();
  await expect(page.getByTestId("selector-group")).toContainText("VoxCPM2 · OpenBMB");
  await expect(page.locator('[data-testid^="voice-option-"]')).toHaveCount(4);
  await page.getByTestId("voice-option-kaan").click();
  await expect(select).toHaveAttribute("data-value", "kaan");
  await page.reload();
  await expect(page.getByTestId("voice-select")).toHaveAttribute("data-value", "kaan");
  expect(await page.evaluate(() => localStorage.getItem("akici.voice"))).toBe("kaan");

  const pill = await page.getByTestId("voice-preview").locator("xpath=..").boundingBox();
  const btn = await page.getByTestId("voice-preview").boundingBox();
  expect(pill?.height).toBe(36);
  expect(btn!.y).toBeGreaterThanOrEqual(pill!.y);
  expect(btn!.y + btn!.height).toBeLessThanOrEqual(pill!.y + pill!.height);
  expect(btn!.x).toBeGreaterThanOrEqual(pill!.x);
  expect(btn!.x + btn!.width).toBeLessThanOrEqual(pill!.x + pill!.width);

  const preview = page.waitForResponse((r) => new URL(r.url()).pathname === "/voice-previews/kaan.mp3");
  await page.getByTestId("voice-preview").click();
  const res = await preview;
  expect([200, 206]).toContain(res.status());
  expect(res.headers()["content-type"]).toContain("audio/mpeg");
  const direct = await page.request.get("/voice-previews/kaan.mp3");
  expect(direct.status()).toBe(200);
  expect(direct.headers()["content-type"]).toContain("audio/mpeg");

  await page.getByTestId("prompt-input").fill(`Ses secimi testi ${Date.now()}`);
  await page.getByTestId("submit-button").click();
  const play = page.getByRole("link", { name: /^(Oynat|Play)$/ });
  await expect(play).toBeVisible({ timeout: 45_000 });
  await play.click();
  await page.waitForURL(/\/a\/[A-Za-z0-9_-]+$/);
  await expectPlayerLoaded(page);
  const slug = new URL(page.url()).pathname.split("/").pop();
  expect(slug).toBeTruthy();

  await expect(page.getByTestId("explainer-page")).toContainText(/Kaan/);

  const detail = (await (await page.request.get(`/api/a/${slug}`)).json()) as {
    voice: string;
    manifestUrl: string | null;
  };
  expect(detail.voice).toBe("kaan");
  expect(detail.manifestUrl).toBeTruthy();
  const manifest = (await (await page.request.get(String(detail.manifestUrl))).json()) as {
    entries: Record<string, { voice: string }>;
  };
  const entries = Object.values(manifest.entries);
  expect(entries.length).toBeGreaterThan(0);
  for (const e of entries) expect(e.voice).toBe("fake-kaan");

  await page.getByTestId("nav-mine").click();
  await expect(page.getByTestId("mine")).toBeVisible();
  await expect(page.getByTestId("mine-voice").first()).toContainText(/Kaan/);
});
