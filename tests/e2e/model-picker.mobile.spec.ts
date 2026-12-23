import { expect, test } from "@playwright/test";
import { signInFast, uniqueUser } from "./fixtures";

test("on a phone one tap opens the model sheet with tall rows, and a tap selects and closes it", async ({ page }) => {
  await signInFast(page, uniqueUser("mpicker"));
  const select = page.getByTestId("model-select");
  await expect(select).toBeVisible();
  await expect(select).toHaveAttribute("data-value", "gemini-3.6-flash");
  await select.tap();
  const sheet = page.getByTestId("selector-sheet");
  await expect(sheet).toBeVisible();
  await expect(page.getByRole("dialog", { name: /Model/ })).toBeVisible();
  await expect(page.getByTestId("selector-group")).toHaveText([
    "Google",
    "Alibaba Qwen",
    "DeepSeek",
    "Z.ai",
    "Google DeepMind",
  ]);
  const rows = page.locator('[data-testid^="model-option-"]');
  await expect(rows).toHaveCount(5);
  await expect(rows.nth(2)).toHaveText(/^DeepSeek v4\.1 Flash\s*(yavaş|slow), ~5-7 (dk|min)/);
  for (let i = 0; i < 5; i++) {
    const box = await rows.nth(i).boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(48);
  }
  await expect(page.locator('[data-testid="selector-sheet"] img[data-logo]')).toHaveCount(4);
  const sheetBox = await sheet.boundingBox();
  const viewport = page.viewportSize();
  expect((sheetBox?.y ?? 0) + (sheetBox?.height ?? 0)).toBeGreaterThanOrEqual((viewport?.height ?? 0) - 1);

  await page.getByTestId("model-option-glm-5.3").tap();
  await expect(sheet).toHaveCount(0);
  await expect(select).toHaveAttribute("data-value", "glm-5.3");
  await expect(select).toBeFocused();
  expect(await page.evaluate(() => localStorage.getItem("akici.model"))).toBe("glm-5.3");

  await select.tap();
  await expect(sheet).toBeVisible();
  await page.getByTestId("selector-backdrop").tap({ position: { x: 10, y: 10 } });
  await expect(sheet).toHaveCount(0);

  await select.tap();
  await expect(sheet).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);

  await page.getByTestId("prompt-input").fill(`Telefon model testi ${Date.now()}`);
  const posted = page.waitForRequest((r) => new URL(r.url()).pathname === "/api/jobs" && r.method() === "POST");
  await page.getByTestId("submit-button").tap();
  expect(((await posted).postDataJSON() as { model?: string }).model).toBe("glm-5.3");
});

test("the sheet traps focus", async ({ page }) => {
  await signInFast(page, uniqueUser("mtrap"));
  await page.getByTestId("model-select").tap();
  await expect(page.getByTestId("selector-sheet")).toBeVisible();
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => !!document.activeElement?.closest('[data-testid="selector-sheet"]'))).toBe(true);
  }
});

test("the sheet is a flat roving-tabindex radiogroup labelled by its title", async ({ page }) => {
  await signInFast(page, uniqueUser("mroving"));
  const select = page.getByTestId("model-select");
  await select.tap();
  const sheet = page.getByTestId("selector-sheet");
  await expect(sheet).toBeVisible();
  const group = page.getByRole("radiogroup");
  await expect(group).toHaveAccessibleName(/Model/);
  await expect(group).not.toHaveAttribute("aria-label", /.+/);
  await expect(sheet.locator('[role="group"]')).toHaveCount(0);
  const rows = page.locator('[data-testid^="model-option-"]');
  await expect(rows.nth(0)).toBeFocused();
  await expect(sheet.locator('[role="radio"][tabindex="0"]')).toHaveCount(1);
  await page.keyboard.press("ArrowDown");
  await expect(rows.nth(1)).toBeFocused();
  await page.keyboard.press("End");
  await expect(rows.nth(4)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(rows.nth(0)).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(rows.nth(4)).toBeFocused();
  await page.keyboard.press("Home");
  await expect(rows.nth(0)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Space");
  await expect(sheet).toHaveCount(0);
  await expect(select).toHaveAttribute("data-value", "qwen3.8-flash-next");
  await expect(select).toBeFocused();

  await select.tap();
  await expect(rows.nth(1)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(select).toHaveAttribute("data-value", "deepseek-v4.1-flash");
});

test("crossing the compact threshold while the sheet is open returns focus to the trigger", async ({ page }) => {
  await signInFast(page, uniqueUser("mrotate"));
  const select = page.getByTestId("model-select");
  await select.tap();
  await expect(page.getByTestId("selector-sheet")).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.getByTestId("selector-sheet")).toHaveCount(0);
  await expect(page.getByTestId("model-select")).toBeFocused();
});
