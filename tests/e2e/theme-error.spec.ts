import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

test("a dark curated theme drives the scene, and a failing scene shows an error", async ({ page }) => {
  const xml = readFileSync(new URL("../fixtures/explainers/theme-midnight-error.xml", import.meta.url), "utf8");
  await page.route("**/explainers/theme-midnight-demo.xml*", (route) =>
    route.fulfill({ contentType: "text/javascript", body: `export default ${JSON.stringify(xml)};` }),
  );
  await page.goto("/?file=theme-midnight-demo");
  const viewport = page.locator(".player-viewport");
  await expect(viewport).toHaveAttribute("data-theme", "midnight");
  expect(await viewport.evaluate((el) => getComputedStyle(el).colorScheme)).toBe("dark");

  const scrub = (value: string) =>
    page.locator("#scrub").evaluate((el: HTMLInputElement, v) => {
      el.value = v;
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }, value);

  await scrub("8");
  const frame = page.frameLocator('iframe[title="A chart on a dark theme"]');
  await expect(frame.locator('[data-akici="chart"] rect[data-index]')).toHaveCount(3, { timeout: 30_000 });
  const dark = await frame.locator("[data-composition-id]").evaluate((el) => {
    const cs = getComputedStyle(el);
    const bar = el.querySelector('[data-akici="chart"] rect[data-index]')!;
    return {
      stage: cs.getPropertyValue("--stage").trim(),
      scheme: cs.colorScheme,
      barFill: getComputedStyle(bar).fill,
    };
  });
  expect(dark.stage).toBe("#0a0c14");
  expect(dark.scheme).toBe("dark");
  expect(dark.barFill).toBe("rgb(142, 162, 255)");
  await expect(page.locator('[data-anchor="dark-chart"] .scene-error:not([hidden])')).toHaveCount(0);

  await scrub("1000");
  await expect(page.locator('[data-anchor="boom"] .scene-error:not([hidden])')).toContainText("Scene error", {
    timeout: 30_000,
  });
});
