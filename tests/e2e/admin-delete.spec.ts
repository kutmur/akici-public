import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { ADMIN_ID, createReady, registerUser, signInFast, uniqueUser, userHeaders } from "./fixtures";

async function inGallery(request: APIRequestContext, slug: string): Promise<boolean> {
  const res = await request.get("/api/gallery");
  if (res.status() !== 200) return false;
  return ((await res.json()) as { items: Array<{ slug: string }> }).items.some((i) => i.slug === slug);
}

async function inLibrary(request: APIRequestContext, owner: string, slug: string): Promise<boolean> {
  const res = await request.get("/api/jobs/mine", { headers: userHeaders(owner) });
  expect(res.status()).toBe(200);
  return ((await res.json()) as { items: Array<{ slug: string }> }).items.some((i) => i.slug === slug);
}

async function explainerUrlOf(request: APIRequestContext, slug: string): Promise<string> {
  const res = await request.get(`/api/a/${slug}`);
  expect(res.status()).toBe(200);
  const url = ((await res.json()) as { explainerUrl: string }).explainerUrl;
  expect((await request.get(url)).status()).toBe(200);
  return url;
}

async function expectGone(page: Page, request: APIRequestContext, owner: string, slug: string, url: string) {
  expect(await inGallery(request, slug)).toBe(false);
  expect(await inLibrary(request, owner, slug)).toBe(false);
  expect((await request.get(`/api/a/${slug}`)).status()).toBe(404);
  expect((await request.get(url)).status()).toBe(404);
  await page.goto(`/a/${slug}`);
  await expect(page.getByTestId("explainer-notfound")).toBeVisible();
}

test("an admin deletes another user's reported explainer from the report queue", async ({ page, request }) => {
  const owner = uniqueUser("adel-own");
  const { slug } = await createReady(request, owner, `Admin silme kuyruk ${Date.now()}`);
  const url = await explainerUrlOf(request, slug);
  expect(await inGallery(request, slug)).toBe(true);
  expect(await inLibrary(request, owner, slug)).toBe(true);

  const reporter = uniqueUser("adel-rep");
  await registerUser(request, reporter);
  const reported = await request.post(`/api/a/${slug}/report`, {
    headers: userHeaders(reporter),
    data: { reason: "spam" },
  });
  expect(reported.status()).toBe(204);

  await signInFast(page, ADMIN_ID);
  await page.goto("/admin");
  const row = page.locator(`[data-testid="admin-report"][data-slug="${slug}"]`);
  await expect(row).toBeVisible();
  await row.getByTestId("admin-delete").click();
  const dialog = page.getByTestId("admin-delete-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("heading")).toContainText(/kal.c. olarak sil|Delete this explainer permanently/);
  await dialog.getByRole("button", { name: /Vazge.|Cancel/ }).click();
  await expect(dialog).toHaveCount(0);
  expect(await inGallery(request, slug)).toBe(true);

  await row.getByTestId("admin-delete").click();
  await page.getByTestId("admin-delete-confirm").click();
  await expect(row).toHaveCount(0);

  await expectGone(page, request, owner, slug, url);
});

test("an admin deletes another user's explainer from its player page", async ({ page, request }) => {
  const owner = uniqueUser("adel-pl");
  const { slug } = await createReady(request, owner, `Admin silme oynatici ${Date.now()}`);
  const url = await explainerUrlOf(request, slug);

  await signInFast(page, ADMIN_ID);
  await page.goto(`/a/${slug}`);
  await expect(page.getByTestId("explainer-page")).toBeVisible();
  await page.getByTestId("admin-delete").click();
  await page.getByTestId("admin-delete-confirm").click();
  await expect(page).toHaveURL(/\/galeri$/);
  await expect(page.locator(`[data-testid="gallery-item"][href="/a/${slug}"]`)).toHaveCount(0);

  await expectGone(page, request, owner, slug, url);
});

test("non-admins see no delete control and the admin route refuses them", async ({ page, request }) => {
  const owner = uniqueUser("adel-no");
  const { slug } = await createReady(request, owner, `Admin silme yetki ${Date.now()}`);
  const other = uniqueUser("adel-other");
  await signInFast(page, other);
  await page.goto(`/a/${slug}`);
  await expect(page.getByTestId("explainer-page")).toBeVisible();
  await expect(page.getByTestId("admin-delete")).toHaveCount(0);
  const res = await request.delete(`/api/admin/jobs/${slug}`, { headers: userHeaders(other) });
  expect(res.status()).toBe(403);
  expect(await inGallery(request, slug)).toBe(true);
});
