import { expect, test } from "@playwright/test";
import { forceFinePointer, signInFast, uniqueUser } from "./fixtures";

test("the composer offers every model, defaults to Gemini and sends the chosen one", async ({ page }) => {
  await signInFast(page, uniqueUser("picker"));
  const select = page.getByTestId("model-select");
  await expect(select).toBeVisible();
  await expect(select).toHaveAccessibleName(/Model/);
  await expect(select).toHaveAttribute("data-value", "gemini-3.6-flash");
  await expect(select).toContainText("Gemini 3.6 Flash");
  await select.click();
  const groups = page.getByTestId("selector-group");
  await expect(groups).toHaveText(["Google", "Alibaba Qwen", "DeepSeek", "Z.ai", "Google DeepMind"]);
  const rows = page.locator('[data-testid^="model-option-"]');
  await expect(rows).toHaveCount(5);
  await expect(rows.nth(0)).toHaveText(/^Gemini 3\.6 Flash\s*(h\u0131zl\u0131|fast), ~20 (sn|s)/);
  await expect(rows.nth(1)).toHaveText(/^Qwen 3\.8 Flash\s*~2 (dk|min)/);
  await expect(rows.nth(2)).toHaveText(/^DeepSeek v4\.1 Flash\s*(yava\u015f|slow), ~5-7 (dk|min)/);
  await expect(rows.nth(3)).toHaveText(/^GLM 5\.3\s*(yava\u015f|slow), ~5-7 (dk|min)/);
  await expect(rows.nth(4)).toHaveText(/^GM\s*Gemma 4 31B\s*~2-4 (dk|min)/);
  await expect(page.locator('[role="menu"] [data-logo="gemma"][data-logo-fallback="true"]')).toBeVisible();
  await expect(page.locator('[role="menuitemradio"][aria-disabled="true"]')).toHaveCount(0);
  await expect(page.locator('[role="menu"] img[data-logo]')).toHaveCount(4);
  await expect(page.locator('[role="menu"] [data-logo="zai"]')).toBeVisible();

  await page.getByTestId("model-option-glm-5.3").click();
  await expect(select).toHaveAttribute("data-value", "glm-5.3");
  await page.reload();
  await expect(page.getByTestId("model-select")).toHaveAttribute("data-value", "glm-5.3");
  expect(await page.evaluate(() => localStorage.getItem("akici.model"))).toBe("glm-5.3");

  await page.getByTestId("prompt-input").fill(`Model secimi testi ${Date.now()}`);
  const posted = page.waitForRequest((r) => new URL(r.url()).pathname === "/api/jobs" && r.method() === "POST");
  await page.getByTestId("submit-button").click();
  const body = (await posted).postDataJSON() as { model?: string };
  expect(body.model).toBe("glm-5.3");
  await expect(page.getByRole("link", { name: /^(Oynat|Play)$/ })).toBeVisible({ timeout: 45_000 });
});

test.describe("touch laptop with a fine pointer", () => {
  test.use({ hasTouch: true });

  test("a plain tap on the trigger opens the dropdown and a tap selects without a long press", async ({ page }) => {
    await forceFinePointer(page);
    await signInFast(page, uniqueUser("touchpick"));
    const select = page.getByTestId("model-select");
    await select.tap();
    await expect(page.getByRole("menu")).toBeVisible();
    await expect(page.getByTestId("selector-sheet")).toHaveCount(0);
    await page.getByTestId("model-option-glm-5.3").tap();
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(select).toHaveAttribute("data-value", "glm-5.3");
    await select.tap();
    await expect(page.getByRole("menu")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
  });

  test("touch edge cases: aborted scroll, tap while open, pen tap", async ({ page }) => {
    await forceFinePointer(page);
    await signInFast(page, uniqueUser("touchedge"));
    const select = page.getByTestId("model-select");
    const box = (await select.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    const fire = (type: string, pointerType: string, dx = 0) =>
      select.dispatchEvent(type, {
        pointerType,
        pointerId: 7,
        button: 0,
        isPrimary: true,
        clientX: x + dx,
        clientY: y,
      });

    await fire("pointerdown", "touch");
    await fire("pointercancel", "touch");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await select.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("menu")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);

    await fire("pointerdown", "touch");
    await fire("pointerup", "touch", 40);
    await expect(page.getByRole("menu")).toHaveCount(0);

    await fire("pointerdown", "pen");
    await fire("pointerup", "pen");
    await expect(page.getByRole("menu")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(select).toBeFocused();

    await select.tap();
    await expect(page.getByRole("menu")).toBeVisible();
    await select.tap({ force: true });
    await expect(page.getByRole("menu")).toHaveCount(0);
  });

  test("a synthetic click opens the menu once and real taps do not double toggle", async ({ page }) => {
    await forceFinePointer(page);
    await signInFast(page, uniqueUser("touchclick"));
    const select = page.getByTestId("model-select");
    await select.evaluate((el) => (el as HTMLElement).click());
    await expect(page.getByRole("menu")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    const start = new Date("2026-01-01T00:00:00Z");
    await page.clock.install({ time: start });
    await page.clock.pauseAt(new Date(start.getTime() + 1000));
    await select.tap();
    await expect(page.getByRole("menu")).toBeVisible();
    await select.evaluate((el) => (el as HTMLElement).click());
    await expect(page.getByRole("menu")).toBeVisible();
    await page.clock.runFor(900);
    await expect(page.getByRole("menu")).toBeVisible();
    await select.evaluate((el) => (el as HTMLElement).click());
    await expect(page.getByRole("menu")).toHaveCount(0);
  });

  test("a second pointer or a foreign pointerup does not disturb the active gesture", async ({ page }) => {
    await forceFinePointer(page);
    await signInFast(page, uniqueUser("touchmulti"));
    const select = page.getByTestId("model-select");
    const box = (await select.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    const fire = (type: string, pointerId: number, isPrimary: boolean, button = 0) =>
      select.dispatchEvent(type, { pointerType: "touch", pointerId, button, isPrimary, clientX: x, clientY: y });
    await fire("pointerdown", 1, true);
    await fire("pointerdown", 2, false);
    await fire("pointerup", 2, false);
    await expect(page.getByRole("menu")).toHaveCount(0);
    await fire("pointerup", 1, true);
    await expect(page.getByRole("menu")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await fire("pointerdown", 3, true, 2);
    await fire("pointerup", 3, true, 2);
    await expect(page.getByRole("menu")).toHaveCount(0);
  });
});
