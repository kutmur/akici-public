import { expect, test } from "@playwright/test";
import {
  acceptTermsInUi,
  createReady,
  expectPlayerLoaded,
  expectNoBlockingOverlay,
  registerUser,
  signInFast,
  uniqueUser,
  userHeaders,
} from "./fixtures";

const PLAY = /^(Oynat|Play)$/;

test("fake sign-in -> terms -> generate succeeds without any invite", async ({ page }) => {
  const user = uniqueUser("flow");
  await page.goto("/");
  await expect(page.getByTestId("landing")).toBeVisible();
  await page.evaluate((id) => localStorage.setItem("akici.fakeUser", id), user);
  await page.getByTestId("sign-in").click();

  await expect(page.getByTestId("terms-modal")).toBeVisible();
  await expect(page.getByTestId("invite-screen")).toHaveCount(0);
  const accept = page.getByTestId("terms-accept");
  await expect(accept).toBeDisabled();
  const ids = ["terms", "transfer", "adult"];
  for (const skipped of ids) {
    for (const id of ids) await page.getByTestId(`terms-check-${id}`).setChecked(id !== skipped);
    await expect(accept).toBeDisabled();
  }
  await acceptTermsInUi(page);
  await expect(page.getByTestId("terms-modal")).toHaveCount(0);
  await expectNoBlockingOverlay(page);

  await page.getByTestId("prompt-input").fill("Hash tabloları nasıl çalışır?");
  await page.getByTestId("submit-button").click();

  await expect(page.getByRole("link", { name: PLAY })).toBeVisible();
  await page.getByRole("link", { name: PLAY }).click();
  await expectPlayerLoaded(page);
});

test("a job is private to its owner while its result stays public", async ({ page, request }) => {
  const owner = uniqueUser("own");
  await signInFast(page, owner);
  await page.getByTestId("prompt-input").fill("Sahiplik testi için bir konu");
  await page.getByTestId("submit-button").click();
  await expect(page.getByRole("link", { name: PLAY })).toBeVisible();
  const slug = new URL((await page.getByRole("link", { name: PLAY }).getAttribute("href")) ?? "", page.url()).pathname
    .split("/")
    .pop();
  const mine = (await (await request.get("/api/jobs/mine", { headers: userHeaders(owner) })).json()) as {
    items: Array<{ id: string; slug: string }>;
  };
  const id = mine.items.find((i) => i.slug === slug)?.id;
  expect(id).toBeTruthy();
  expect((await request.get(`/api/jobs/${id}`, { headers: userHeaders(owner) })).status()).toBe(200);
  expect((await request.get(`/api/jobs/${id}`)).status()).toBe(404);
  expect((await request.get(`/api/jobs/${id}`, { headers: userHeaders(uniqueUser("other")) })).status()).toBe(404);
  expect((await request.get(`/api/jobs/${id}/result`)).status()).toBe(200);
});

test("the daily quota ends on the 4th attempt", async ({ page, request }) => {
  const user = uniqueUser("quota");
  await signInFast(page, user);

  const created: string[] = [];
  for (let i = 1; i <= 3; i++) {
    created.push((await createReady(request, user, `Kota denemesi numara ${i}`)).id);
  }
  await page.reload();
  await page.getByTestId("prompt-input").fill("Dördüncü deneme");
  await page.getByTestId("submit-button").click();
  await expect(page.getByTestId("composer-notice")).toContainText("Bugünlük hakkın doldu");

  const refused = await request.post("/api/jobs", {
    headers: userHeaders(user),
    data: { prompt: "Dördüncü deneme", language: "tr" },
  });
  expect(refused.status()).toBe(403);
  expect(((await refused.json()) as { error: { code: string } }).error.code).toBe("INSUFFICIENT_CREDITS");

  const mine = await request.get("/api/jobs/mine", { headers: userHeaders(user) });
  expect(mine.status()).toBe(200);
  const ids = ((await mine.json()) as { items: Array<{ id: string }> }).items.map((i) => i.id);
  expect(ids.sort()).toEqual([...created].sort());
});

test("a second job while the first is still running is refused with JOB_IN_PROGRESS", async ({ request }) => {
  const user = uniqueUser("busy");
  await registerUser(request, user);

  const first = await request.post("/api/jobs", {
    headers: userHeaders(user),
    data: { prompt: "Aktif iş kuralı için ilk konu", language: "tr" },
  });
  expect(first.status()).toBe(202);
  const firstId = String(((await first.json()) as { job?: { id?: string } }).job?.id ?? "");
  expect(firstId).not.toBe("");

  const second = await request.post("/api/jobs", {
    headers: userHeaders(user),
    data: { prompt: "Aktif iş kuralı için ikinci konu", language: "tr" },
  });
  expect(second.status()).toBe(429);
  expect(((await second.json()) as { error: { code: string } }).error.code).toBe("JOB_IN_PROGRESS");

  const mine = await request.get("/api/jobs/mine", { headers: userHeaders(user) });
  expect(mine.status()).toBe(200);
  const ids = ((await mine.json()) as { items: Array<{ id: string }> }).items.map((i) => i.id);
  expect(ids).toEqual([firstId]);
});

test("a prompt flagged by moderation shows the content-policy message and creates nothing", async ({ page }) => {
  await signInFast(page, uniqueUser("mod"));
  await page.getByTestId("prompt-input").fill("Zararlı bir konu [[flag]]");
  await page.getByTestId("submit-button").click();
  await expect(page.getByTestId("composer-notice")).toContainText("Bu konuyu anlatamıyoruz");
  await expect(page.getByTestId("progress-status")).toHaveCount(0);

  await page.getByTestId("prompt-input").fill("Hash tabloları nasıl çalışır?");
  await page.getByTestId("submit-button").click();
  await expect(page.getByRole("link", { name: PLAY })).toBeVisible();
});

test("signing out returns to the landing and drops the session cookie", async ({ page, context }) => {
  await signInFast(page, uniqueUser("out"));
  expect((await context.cookies()).some((c) => c.name === "__session")).toBe(true);
  await page.getByTestId("user-menu").click();
  await page.getByTestId("sign-out").click();
  await expect(page.getByTestId("landing")).toBeVisible();
  expect((await context.cookies()).some((c) => c.name === "__session" && c.value !== "")).toBe(false);
});
