import { expect, test } from "@playwright/test";
import { ADMIN_ID, signInFast } from "./fixtures";

for (const width of [640, 768, 900]) {
  test(`the top bar with an admin signed in fits at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await signInFast(page, ADMIN_ID);
    await expect(page.getByTestId("nav-admin")).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    for (const id of ["nav-gallery", "nav-mine", "nav-admin"]) {
      const box = await page.getByTestId(id).boundingBox();
      expect((box?.x ?? -1) + (box?.width ?? 0)).toBeLessThanOrEqual(width);
    }
  });
}

for (const width of [360, 1280]) {
  test(`the header brand shows only the wordmark at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/");
    await expect(page.locator('header a[href="/"]')).toHaveText("akıcı");
    await expect(page.locator("header").first()).not.toContainText(/demo/i);
  });
}
