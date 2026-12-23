import { expect, test, type APIRequestContext } from "@playwright/test";
import { createReady, expectPlayerLoaded, signInFast, uniqueUser, userHeaders } from "./fixtures";

async function inGallery(request: APIRequestContext, slug: string): Promise<boolean> {
  const res = await request.get("/api/gallery");
  if (res.status() !== 200) return false;
  return ((await res.json()) as { items: Array<{ slug: string }> }).items.some((i) => i.slug === slug);
}

test("browse the gallery, open an item and report it", async ({ page, request }) => {
  const owner = uniqueUser("gal-own");
  const prompt = `Galeri raporu testi ${Date.now()}`;
  const { slug } = await createReady(request, owner, prompt);

  const reporter = uniqueUser("gal-rep");
  await signInFast(page, reporter);
  await page.getByTestId("nav-gallery").click();
  await expect(page).toHaveURL(/\/galeri$/);
  await expect(page.getByTestId("gallery")).toBeVisible();
  const card = page.locator(`[data-testid="gallery-item"][href="/a/${slug}"]`);
  await expect(card).toBeVisible();
  await card.click();
  await expect(page.getByTestId("explainer-page")).toBeVisible();
  await expectPlayerLoaded(page);
  await expect(page.getByTestId("ai-disclaimer")).toContainText(
    /Yapay zekâ ile üretildi, hata içerebilir\.|AI-generated, may contain errors\./,
  );

  const meta = (await (await request.get(`/api/a/${slug}`)).json()) as { explainerUrl: string };
  expect((await request.get(meta.explainerUrl)).status()).toBe(200);

  await page.getByTestId("report-button").click();
  await page.getByTestId("report-reason").selectOption("spam");
  await page.getByTestId("report-detail").fill("e2e report");
  const reportRequest = page.waitForRequest(
    (r) => r.method() === "POST" && new URL(r.url()).pathname === `/api/a/${slug}/report`,
  );
  await page.getByTestId("report-submit").click();
  expect((await reportRequest).headers()["x-turnstile-token"]).toBe("fake-ok");
  await expect(page.getByText(/Bildirimin al|Report received/)).toBeVisible();

  await page.getByTestId("report-button").click();
  await page.getByTestId("report-submit").click();
  await expect(page.getByTestId("report-error")).toContainText(/Zaten bildirdin|already reported/);
});

test("an unknown slug shows the friendly 404 state", async ({ page }) => {
  await page.goto("/a/no-such-slug-e2e");
  await expect(page.getByTestId("explainer-notfound")).toBeVisible();
});

test("the owner deletes an explainer and it leaves the gallery", async ({ page, request }) => {
  const owner = uniqueUser("gal-del");
  const { slug } = await createReady(request, owner, `Silinecek anlatim ${Date.now()}`);
  expect(await inGallery(request, slug)).toBe(true);

  await signInFast(page, owner, { registered: true });
  await page.getByTestId("nav-mine").click();
  await expect(page.getByTestId("mine")).toBeVisible();
  const row = page.getByTestId("mine-item").first();
  await expect(row).toBeVisible();
  await row.getByTestId("mine-delete").click();
  await row.getByTestId("mine-delete-confirm").click();
  await expect(page.getByTestId("mine-item")).toHaveCount(0);

  expect(await inGallery(request, slug)).toBe(false);
  expect((await request.get(`/api/a/${slug}`)).status()).toBe(404);
});

test("a repeated identical prompt is a cache hit that lands on /a/:slug and costs one credit", async ({
  page,
  request,
}) => {
  const prompt = `Onbellek testi ${Date.now()}`;
  const first = uniqueUser("gal-c1");
  const { slug } = await createReady(request, first, prompt);

  const second = uniqueUser("gal-c2");
  await signInFast(page, second);
  const before = (await (await request.get("/api/me", { headers: userHeaders(second) })).json()) as {
    quota: { balance: number } | null;
  };
  await page.getByTestId("prompt-input").fill(prompt);
  await page.getByTestId("submit-button").click();
  await page.waitForURL(new RegExp(`/a/${slug}$`), { timeout: 20_000 });
  await expect(page.getByTestId("explainer-page")).toBeVisible();
  const after = (await (await request.get("/api/me", { headers: userHeaders(second) })).json()) as {
    quota: { balance: number } | null;
  };
  expect(after.quota?.balance).toBe((before.quota?.balance ?? 0) - 1);
});
