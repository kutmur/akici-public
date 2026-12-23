import { expect, test, type Page } from "@playwright/test";
import { expectNoBlockingOverlay, expectPlayerLoaded, signInAs, signInFast, uniqueUser } from "./fixtures";

async function playHalf(page: Page): Promise<void> {
  const frame = page.frameLocator('[data-testid="explainer-player"]');
  const scrub = frame.locator("#scrub");
  const max = Number(await scrub.getAttribute("max"));
  expect(max).toBeGreaterThan(1);
  const target = Math.min(30, 0.5 * max) + 1.5;
  expect(target).toBeLessThan(max);
  await frame.locator("button.play").click();
  await expect
    .poll(async () => Number(await scrub.inputValue()), { timeout: 60_000, intervals: [250] })
    .toBeGreaterThanOrEqual(target);
  await frame.locator("button.play").click();
}

test("full user journey: sign in, generate, cancel, play, rate, publish, report and delete", async ({
  page,
  browser,
  request,
}) => {
  test.setTimeout(240_000);
  const apiResponses: Array<{ url: string; requestId: string | null }> = [];
  page.on("response", (res) => {
    const url = new URL(res.url());
    if (url.pathname.startsWith("/api/")) {
      apiResponses.push({
        url: `${res.request().method()} ${url.pathname}`,
        requestId: res.headers()["x-request-id"] ?? null,
      });
    }
  });

  const health = await request.get("/healthz");
  expect(health.status()).toBe(200);
  expect(health.headers()["x-request-id"]).toBeTruthy();
  const robots = await request.get("/robots.txt");
  expect(robots.status()).toBe(200);
  expect(await robots.text()).toContain("User-agent");

  await page.goto("/");
  await expect(page.getByTestId("landing")).toBeVisible();
  await expect(page.getByTestId("site-footer")).toBeVisible();
  await page.getByTestId("footer-privacy").click();
  await expect(page).toHaveURL(/\/gizlilik$/);
  await expect(page.getByTestId("legal-page")).toBeVisible();

  const owner = uniqueUser("smoke-own");
  await signInAs(page, owner);
  await expect(page.getByTestId("credits-pill")).toContainText(/\d+/);

  await page.getByTestId("prompt-input").fill("Smoke iptal edilecek konu");
  await page.getByTestId("submit-button").click();
  await expect(page.getByTestId("progress-status")).toBeVisible();
  await page.getByTestId("cancel-button").click();
  await expect(page.getByTestId("job-cancelled")).toBeVisible();
  await expectNoBlockingOverlay(page);
  await page.getByRole("button", { name: /^(Yeni konu|New topic)$/ }).click();

  const prompt = "Smoke hash tabloları nasıl çalışır?";
  await page.getByTestId("prompt-input").fill(prompt);
  await page.getByTestId("submit-button").click();
  const play = page.getByRole("link", { name: /^(Oynat|Play)$/ });
  await expect(play).toBeVisible({ timeout: 45_000 });
  await play.click();
  await page.waitForURL(/\/a\/[A-Za-z0-9_-]+$/);
  await expectPlayerLoaded(page);
  const slug = new URL(page.url()).pathname.split("/").pop() ?? "";
  expect(slug).not.toBe("");

  await expect(page.getByTestId("feedback-card")).toHaveCount(0);
  await playHalf(page);
  await expect(page.getByTestId("feedback-card")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("feedback-rating-8").click();
  await page.getByTestId("feedback-submit").click();
  await expect(page.getByTestId("feedback-saved")).toContainText("8");

  const gallery = async (): Promise<boolean> => {
    const res = await request.get("/api/gallery");
    expect(res.status()).toBe(200);
    return ((await res.json()) as { items: Array<{ slug: string }> }).items.some((i) => i.slug === slug);
  };
  expect(await gallery()).toBe(true);

  const reporterCtx = await browser.newContext({
    baseURL: test.info().project.use.baseURL ?? "http://localhost:5178",
  });
  const reporterPage = await reporterCtx.newPage();
  await signInFast(reporterPage, uniqueUser("smoke-rep"));
  await reporterPage.getByTestId("nav-gallery").click();
  await expect(reporterPage.getByTestId("gallery")).toBeVisible();
  const card = reporterPage.locator(`[data-testid="gallery-item"][href="/a/${slug}"]`);
  await expect(card).toBeVisible();
  await card.click();
  await expect(reporterPage.getByTestId("explainer-page")).toBeVisible();
  await expectPlayerLoaded(reporterPage);
  await reporterPage.getByTestId("report-button").click();
  await reporterPage.getByTestId("report-reason").selectOption("spam");
  await reporterPage.getByTestId("report-detail").fill("smoke report");
  await reporterPage.getByTestId("report-submit").click();
  await expect(reporterPage.getByText(/Bildirimin al|Report received/)).toBeVisible();
  await reporterCtx.close();

  await page.getByTestId("nav-mine").click();
  await expect(page.getByTestId("mine")).toBeVisible();
  const row = page.getByTestId("mine-item").filter({ has: page.getByTestId("mine-open") });
  await expect(page.getByTestId("mine-item")).toHaveCount(2);
  await expect(row).toBeVisible();
  await row.getByTestId("mine-delete").click();
  await row.getByTestId("mine-delete-confirm").click();
  await expect(page.getByTestId("mine-item")).toHaveCount(1);
  await expect(page.getByTestId("mine-open")).toHaveCount(0);

  expect(await gallery()).toBe(false);
  expect((await request.get(`/api/a/${slug}`)).status()).toBe(404);
  await page.goto(`/a/${slug}`);
  await expect(page.getByTestId("explainer-notfound")).toBeVisible();

  expect(apiResponses.length).toBeGreaterThan(5);
  expect(apiResponses.filter((r) => !r.requestId).map((r) => r.url)).toEqual([]);
});
