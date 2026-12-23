import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { expectPlayerLoaded, registerUser, signInFast, uniqueUser, userHeaders } from "./fixtures";

async function createReady(request: APIRequestContext, user: string): Promise<string> {
  await registerUser(request, user);
  const res = await request.post("/api/jobs", {
    headers: userHeaders(user),
    data: { prompt: `Geri bildirim testi ${Date.now()}`, language: "tr" },
  });
  expect(res.status()).toBe(202);
  const id = String(((await res.json()) as { job?: { id: string } }).job?.id);
  await expect
    .poll(async () => {
      const r = await request.get(`/api/jobs/${id}`, { headers: userHeaders(user) });
      return ((await r.json()) as { job?: { status?: string } }).job?.status;
    })
    .toBe("ready");
  const mine = (await (await request.get("/api/jobs/mine", { headers: userHeaders(user) })).json()) as {
    items: Array<{ id: string; slug: string }>;
  };
  const slug = mine.items.find((i) => i.id === id)?.slug ?? "";
  expect(slug).toBeTruthy();
  return slug;
}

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

async function seekNearEndAndPlay(page: Page): Promise<void> {
  const frame = page.frameLocator('[data-testid="explainer-player"]');
  const scrub = frame.locator("#scrub");
  const max = Number(await scrub.getAttribute("max"));
  await scrub.evaluate(
    (el, v) => {
      const input = el as HTMLInputElement;
      input.value = String(v);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    },
    Math.max(0, max - 1),
  );
  await frame.locator("button.play").click();
  await expect
    .poll(async () => Number(await scrub.inputValue()), { timeout: 15_000, intervals: [200] })
    .toBeGreaterThanOrEqual(max - 0.1);
}

test("seeking to the end without playing does not offer the feedback card", async ({ page, request }) => {
  const user = uniqueUser("fbskip");
  const slug = await createReady(request, user);
  await signInFast(page, user, { registered: true });
  await page.goto(`/a/${slug}`);
  await expectPlayerLoaded(page);
  await seekNearEndAndPlay(page);
  await page.waitForTimeout(2000);
  await expect(page.getByTestId("feedback-card")).toHaveCount(0);
});

test("rate an explainer after playing it, see it again after a reload, edit it, and see the sign-in gate when signed out", async ({
  page,
  browser,
  request,
}) => {
  test.setTimeout(150_000);
  const user = uniqueUser("fb");
  const slug = await createReady(request, user);
  const endpoint = `/api/a/${slug}/feedback`;

  await signInFast(page, user, { registered: true });
  await page.goto(`/a/${slug}`);
  await expectPlayerLoaded(page);
  await expect(page.getByTestId("feedback-card")).toHaveCount(0);
  await playHalf(page);
  await expect(page.getByTestId("feedback-card")).toBeVisible({ timeout: 30_000 });

  await page.getByTestId("feedback-rating-7").click();
  await page.locator('[data-testid^="feedback-tag-"]').first().click();
  await page.getByTestId("feedback-comment").fill("e2e comment");
  await page.getByTestId("feedback-submit").click();
  await expect(page.getByTestId("feedback-saved")).toBeVisible();

  let got = (await (await page.request.get(endpoint)).json()) as { feedback: { rating: number } | null };
  expect(got.feedback?.rating).toBe(7);

  await page.reload();
  await expectPlayerLoaded(page);
  await expect(page.getByTestId("feedback-saved")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("feedback-saved")).toContainText("7");
  await page.getByTestId("feedback-edit").click();
  await expect(page.getByTestId("feedback-rating-7")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("feedback-comment")).toHaveValue("e2e comment");
  await page.getByTestId("feedback-rating-9").click();
  await page.getByTestId("feedback-submit").click();
  await expect(page.getByTestId("feedback-saved")).toContainText("9");

  got = (await (await page.request.get(endpoint)).json()) as { feedback: { rating: number } | null };
  expect(got.feedback?.rating).toBe(9);

  await page.reload();
  await expectPlayerLoaded(page);
  await expect(page.getByTestId("feedback-saved")).toContainText("9", { timeout: 15_000 });
  await page.getByTestId("feedback-dismiss").click();
  await expect(page.getByTestId("feedback-card")).toHaveCount(0);
  await page.reload();
  await expectPlayerLoaded(page);
  await page.waitForTimeout(1500);
  await expect(page.getByTestId("feedback-card")).toHaveCount(0);

  const anon = await browser.newContext({ baseURL: test.info().project.use.baseURL ?? "http://localhost:5178" });
  const anonPage = await anon.newPage();
  await anonPage.goto(`/a/${slug}`);
  await expectPlayerLoaded(anonPage);
  await playHalf(anonPage);
  await expect(anonPage.getByTestId("feedback-signin")).toBeVisible({ timeout: 30_000 });
  const put = await anonPage.request.put(endpoint, { data: { rating: 5, tags: [], comment: null } });
  expect(put.status()).toBe(401);
  await anon.close();
});
