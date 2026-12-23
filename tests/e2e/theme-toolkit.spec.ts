import { expect, test } from "@playwright/test";

const PAPER_STAGE = "#fbfaf7";
const CLASSIC_STAGE = "#131a19";

test("a theme=paper explainer renders light tokens and the toolkit draws inside the scene iframe", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/?file=theme-toolkit-demo");

  const viewport = page.locator(".player-viewport");
  await expect(viewport).toHaveAttribute("data-theme", "paper");
  const hostTokens = await viewport.evaluate((el) => {
    const cs = getComputedStyle(el);
    return {
      stage: cs.getPropertyValue("--stage").trim(),
      ink: cs.getPropertyValue("--ink").trim(),
      scheme: cs.colorScheme,
    };
  });
  expect(hostTokens.stage).toBe(PAPER_STAGE);
  expect(hostTokens.scheme).toBe("light");
  expect(await viewport.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgb(251, 250, 247)");

  await page.locator("#scrub").evaluate((el: HTMLInputElement) => {
    el.value = "12";
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });

  const frame = page.frameLocator("iframe.scene-frame");
  await expect(frame.locator('[data-akici="rough"]').first()).toBeAttached({ timeout: 30_000 });
  await expect(frame.locator('[data-akici="icon"]').first()).toBeAttached();
  await expect(frame.locator('[data-akici="chart"] rect[data-index]')).toHaveCount(4);

  const sceneTokens = await frame.locator("[data-composition-id]").evaluate((el) => {
    const cs = getComputedStyle(el);
    const bar = el.querySelector('[data-akici="chart"] rect[data-index]')!;
    return {
      stage: cs.getPropertyValue("--stage").trim(),
      sa: cs.getPropertyValue("--sa").trim(),
      font: cs.getPropertyValue("--body").trim(),
      barFill: getComputedStyle(bar).fill,
      hasAkici: typeof (window as unknown as { akici?: unknown }).akici,
    };
  });
  expect(sceneTokens.stage).toBe(PAPER_STAGE);
  expect(sceneTokens.sa).toBe("#2748b8");
  expect(sceneTokens.font).not.toContain("Schibsted");
  expect(sceneTokens.font).toContain("system-ui");
  expect(sceneTokens.barFill).toBe("rgb(39, 72, 184)");
  expect(sceneTokens.hasAkici).toBe("object");

  await expect(page.locator(".scene-error:not([hidden])")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("an explainer without a theme keeps the classic dark look", async ({ page }) => {
  await page.goto("/?file=how-the-player-works");
  const viewport = page.locator(".player-viewport");
  await expect(viewport).toHaveAttribute("data-theme", "classic");
  expect(await viewport.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgb(19, 26, 25)");
  expect(await viewport.evaluate((el) => getComputedStyle(el).colorScheme)).toBe("dark");
  expect(await viewport.evaluate((el) => getComputedStyle(el).getPropertyValue("--stage").trim())).toBe(CLASSIC_STAGE);
});
