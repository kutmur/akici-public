import { expect, test } from "@playwright/test";
import { signInFast, uniqueUser } from "./fixtures";

test("on a phone the voice sheet opens with one tap, selects with a tap, and preview is a 44px target", async ({
  page,
}) => {
  await signInFast(page, uniqueUser("mvoice"));
  const select = page.getByTestId("voice-select");
  await expect(select).toBeVisible();
  await select.tap();
  await expect(page.getByTestId("selector-sheet")).toBeVisible();
  await expect(page.getByTestId("selector-group")).toContainText("VoxCPM2 · OpenBMB");
  const rows = page.locator('[data-testid^="voice-option-"]');
  await expect(rows).toHaveCount(4);
  for (let i = 0; i < 4; i++) {
    expect((await rows.nth(i).boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(48);
  }
  await page.getByTestId("voice-option-kaan").tap();
  await expect(page.getByTestId("selector-sheet")).toHaveCount(0);
  await expect(select).toHaveAttribute("data-value", "kaan");
  expect(await page.evaluate(() => localStorage.getItem("akici.voice"))).toBe("kaan");

  const preview = page.getByTestId("voice-preview");
  const box = await preview.boundingBox();
  expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  const pill = await preview.locator("xpath=..").boundingBox();
  expect(pill?.height ?? 0).toBeGreaterThanOrEqual(44);
  expect(box!.y).toBeGreaterThanOrEqual(pill!.y);
  expect(box!.y + box!.height).toBeLessThanOrEqual(pill!.y + pill!.height);
  const response = page.waitForResponse((r) => new URL(r.url()).pathname === "/voice-previews/kaan.mp3");
  await preview.tap();
  expect([200, 206]).toContain((await response).status());
});
