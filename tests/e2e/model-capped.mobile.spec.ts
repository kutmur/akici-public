import { expect, test } from "@playwright/test";
import { pretendGeminiOpenUntilFirstJob, signInFast, uniqueUser } from "./fixtures";

const GEMINI = "gemini-3.6-flash";
const QWEN = "qwen3.8-flash-next";
const CAP_TEXT = /Gemini (kapasitesi|capacity)/;
const PLAY = /^(Oynat|Play)$/;

test("on a phone the capped Gemini row is disabled, shows its reason as text and cannot be tapped", async ({
  page,
}) => {
  await signInFast(page, uniqueUser("mcapped"));
  const select = page.getByTestId("model-select");
  await expect(select).toHaveAttribute("data-value", "");
  await expect(page.getByTestId("model-capped-note")).toBeVisible();
  await expect(page.getByTestId("model-capped-note")).toHaveText(CAP_TEXT);
  await expect(select).toHaveAttribute("aria-describedby", "model-select-note");
  const prompt = `Telefon kapasite testi ${Date.now()}`;
  await page.getByTestId("prompt-input").fill(prompt);
  await expect(page.getByTestId("submit-button")).toBeDisabled();
  await expect(page.getByTestId("model-required")).toBeVisible();

  await select.tap();
  const sheet = page.getByTestId("selector-sheet");
  await expect(sheet).toBeVisible();
  const gemini = page.getByTestId(`model-option-${GEMINI}`);
  await expect(gemini).toHaveAttribute("data-locked", "");
  await expect(gemini).toHaveAttribute("aria-disabled", "true");
  await expect(gemini.getByTestId("selector-reason")).toBeVisible();
  await expect(gemini.getByTestId("selector-reason")).toHaveText(CAP_TEXT);
  await expect(gemini).toHaveAccessibleName(CAP_TEXT);
  expect((await gemini.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(48);
  const rows = page.locator('[data-testid^="model-option-"]');
  await expect(rows.nth(1)).toBeFocused();
  await expect(sheet.locator('[role="radio"][tabindex="0"]')).toHaveCount(1);
  await expect(gemini).toHaveAttribute("tabindex", "-1");
  await page.keyboard.press("ArrowUp");
  await expect(rows.nth(4)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(rows.nth(1)).toBeFocused();
  await page.keyboard.press("Home");
  await expect(rows.nth(1)).toBeFocused();
  await gemini.tap({ force: true });
  await expect(sheet).toBeVisible();
  await expect(select).toHaveAttribute("data-value", "");
  await page.getByTestId(`model-option-${QWEN}`).tap();
  await expect(sheet).toHaveCount(0);
  await expect(select).toHaveAttribute("data-value", QWEN);
  await expect(page.getByTestId("prompt-input")).toHaveValue(prompt);

  const posted = page.waitForRequest((r) => new URL(r.url()).pathname === "/api/jobs" && r.method() === "POST");
  await page.getByTestId("submit-button").tap();
  expect(((await posted).postDataJSON() as { model?: string }).model).toBe(QWEN);
  await expect(page.getByRole("link", { name: PLAY })).toBeVisible({ timeout: 45_000 });
});

test("on a phone the cap reached after typing keeps the prompt, locks Gemini and an EVREN pick succeeds", async ({
  page,
}) => {
  await pretendGeminiOpenUntilFirstJob(page);
  await signInFast(page, uniqueUser("mcapped-late"));
  const select = page.getByTestId("model-select");
  await expect(select).toHaveAttribute("data-value", GEMINI);
  const prompt = `Telefon gec kapasite ${Date.now()}`;
  await page.getByTestId("prompt-input").fill(prompt);

  const refused = page.waitForResponse(
    (r) => new URL(r.url()).pathname === "/api/jobs" && r.request().method() === "POST",
  );
  await page.getByTestId("submit-button").tap();
  expect((await refused).status()).toBe(409);
  await expect(page.getByTestId("composer-notice")).toHaveText(CAP_TEXT);
  await expect(page.getByTestId("prompt-input")).toHaveValue(prompt);
  await expect(select).toHaveAttribute("data-value", "");
  await expect(page.getByTestId("submit-button")).toBeDisabled();

  await select.tap();
  const sheet = page.getByTestId("selector-sheet");
  await expect(sheet).toBeVisible();
  const gemini = page.getByTestId(`model-option-${GEMINI}`);
  await expect(gemini).toHaveAttribute("aria-disabled", "true");
  await expect(gemini.getByTestId("selector-reason")).toHaveText(CAP_TEXT);
  await page.getByTestId(`model-option-${QWEN}`).tap();
  await expect(sheet).toHaveCount(0);
  await expect(select).toHaveAttribute("data-value", QWEN);
  await expect(page.getByTestId("prompt-input")).toHaveValue(prompt);

  const posted = page.waitForRequest((r) => new URL(r.url()).pathname === "/api/jobs" && r.method() === "POST");
  await page.getByTestId("submit-button").tap();
  expect(((await posted).postDataJSON() as { model?: string }).model).toBe(QWEN);
  await expect(page.getByRole("link", { name: PLAY })).toBeVisible({ timeout: 45_000 });
});
