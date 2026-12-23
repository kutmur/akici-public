import { expect, test } from "@playwright/test";
import { pretendGeminiOpenUntilFirstJob, signInFast, uniqueUser } from "./fixtures";

const GEMINI = "gemini-3.6-flash";
const QWEN = "qwen3.8-flash-next";
const CAP_TEXT = /Gemini (kapasitesi|capacity)/;
const PLAY = /^(Oynat|Play)$/;

test("with the Gemini cap reached no model is preselected, Gemini is locked and an EVREN pick serves the job", async ({
  page,
}) => {
  await signInFast(page, uniqueUser("capped"));
  const select = page.getByTestId("model-select");
  await expect(select).toBeVisible();
  await expect(select).toHaveAttribute("data-value", "");
  await expect(page.getByTestId("model-capped-note")).toBeVisible();
  await expect(page.getByTestId("model-capped-note")).toHaveText(CAP_TEXT);
  await expect(select).toHaveAttribute("aria-describedby", "model-select-note");

  const prompt = `Kapasite testi ${Date.now()}`;
  await page.getByTestId("prompt-input").fill(prompt);
  const submit = page.getByTestId("submit-button");
  await expect(submit).toBeDisabled();
  await expect(page.getByTestId("model-required")).toBeVisible();
  await expect(submit).toHaveAttribute("aria-describedby", "model-required-note");

  await select.click();
  const gemini = page.getByTestId(`model-option-${GEMINI}`);
  await expect(gemini).toHaveAttribute("data-locked", "");
  await expect(gemini).toHaveAttribute("aria-disabled", "true");
  await expect(gemini.getByTestId("selector-reason")).toHaveText(CAP_TEXT);
  await gemini.hover();
  await expect(page.getByTestId("selector-tooltip")).toHaveText(CAP_TEXT);
  await gemini.click({ force: true });
  await expect(select).toHaveAttribute("data-value", "");
  await page.getByTestId(`model-option-${QWEN}`).click();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(select).toHaveAttribute("data-value", QWEN);
  await expect(page.getByTestId("prompt-input")).toHaveValue(prompt);

  const posted = page.waitForRequest((r) => new URL(r.url()).pathname === "/api/jobs" && r.method() === "POST");
  await expect(submit).toBeEnabled();
  await submit.click();
  expect(((await posted).postDataJSON() as { model?: string }).model).toBe(QWEN);
  await expect(page.getByRole("link", { name: PLAY })).toBeVisible({ timeout: 45_000 });
});

test("the cap is reached after typing: the server refuses Gemini, the prompt stays and an EVREN pick succeeds", async ({
  page,
}) => {
  await pretendGeminiOpenUntilFirstJob(page);
  await signInFast(page, uniqueUser("capped-late"));
  const select = page.getByTestId("model-select");
  await expect(select).toHaveAttribute("data-value", GEMINI);
  const prompt = `Gec kapasite testi ${Date.now()}`;
  await page.getByTestId("prompt-input").fill(prompt);

  const refused = page.waitForResponse(
    (r) => new URL(r.url()).pathname === "/api/jobs" && r.request().method() === "POST",
  );
  await page.getByTestId("submit-button").click();
  const res = await refused;
  expect(res.status()).toBe(409);
  expect(((await res.json()) as { error: { code: string } }).error.code).toBe("GEMINI_CAPACITY_REACHED");

  await expect(page.getByTestId("composer-notice")).toHaveText(CAP_TEXT);
  await expect(page.getByTestId("prompt-input")).toHaveValue(prompt);
  await expect(select).toHaveAttribute("data-value", "");
  await expect(page.getByTestId("submit-button")).toBeDisabled();
  await expect(page.getByTestId("model-capped-note")).toHaveCount(0);

  await select.click();
  const gemini = page.getByTestId(`model-option-${GEMINI}`);
  await expect(gemini).toHaveAttribute("aria-disabled", "true");
  await expect(gemini.getByTestId("selector-reason")).toHaveText(CAP_TEXT);
  await page.getByTestId(`model-option-${QWEN}`).click();
  await expect(select).toHaveAttribute("data-value", QWEN);
  await expect(page.getByTestId("prompt-input")).toHaveValue(prompt);

  const posted = page.waitForRequest((r) => new URL(r.url()).pathname === "/api/jobs" && r.method() === "POST");
  await page.getByTestId("submit-button").click();
  expect(((await posted).postDataJSON() as { model?: string }).model).toBe(QWEN);
  await expect(page.getByRole("link", { name: PLAY })).toBeVisible({ timeout: 45_000 });
});

test("the capped Gemini row is reachable by keyboard, announces its reason and cannot be selected", async ({
  page,
}) => {
  await signInFast(page, uniqueUser("capped-kb"));
  const select = page.getByTestId("model-select");
  await expect(select).toBeVisible();
  await page.getByTestId("prompt-input").focus();
  for (let i = 0; i < 12 && !(await select.evaluate((el) => el === document.activeElement)); i++) {
    await page.keyboard.press("Tab");
  }
  await expect(select).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menu")).toBeVisible();
  const gemini = page.getByTestId(`model-option-${GEMINI}`);
  for (let i = 0; i < 6 && !(await gemini.evaluate((el) => el === document.activeElement)); i++) {
    await page.keyboard.press("ArrowDown");
  }
  await expect(gemini).toBeFocused();
  await expect(gemini).toHaveAttribute("aria-disabled", "true");
  await expect(gemini.getByTestId("selector-reason")).toBeVisible();
  await expect(page.getByTestId("selector-tooltip").first()).toHaveText(CAP_TEXT);
  await expect(gemini).toHaveAccessibleName(CAP_TEXT);
  await page.keyboard.press("Enter");
  await expect(select).toHaveAttribute("data-value", "");
});
