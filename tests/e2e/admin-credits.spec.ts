import { expect, test } from "@playwright/test";
import { ADMIN_ID, signInFast, uniqueUser, userHeaders } from "./fixtures";

test("the admin finds a user, grants credits once and the user sees the real balance", async ({
  page,
  browser,
  request,
}) => {
  const userId = uniqueUser("grant");
  const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL ?? "http://localhost:5178" });
  const userPage = await ctx.newPage();
  await signInFast(userPage, userId);
  await expect(userPage.getByTestId("credits-pill")).toContainText("3");

  await signInFast(page, ADMIN_ID);
  await page.goto("/admin");
  await expect(page.getByTestId("admin-credits")).toBeVisible();
  await page.getByTestId("admin-user-search").fill(userId);
  await page.getByTestId("admin-user-search-submit").click();
  const row = page.getByTestId("admin-user").filter({ hasText: userId });
  await expect(row).toHaveCount(1);
  await expect(row.getByTestId("admin-user-balance")).toContainText("3");

  const submit = row.getByTestId("admin-credit-submit");
  await expect(submit).toBeDisabled();
  await row.getByTestId("admin-credit-add").fill("0");
  await expect(submit).toBeDisabled();
  await row.getByTestId("admin-credit-add").fill("20");

  page.once("dialog", (d) => void d.dismiss());
  await submit.click();
  await expect(row.getByTestId("admin-credit-result")).toHaveText("");

  page.once("dialog", (d) => void d.accept());
  await submit.click();
  await expect(row.getByTestId("admin-credit-result")).toContainText("3");
  await expect(row.getByTestId("admin-credit-result")).toContainText("23");
  await expect(row.getByTestId("admin-user-balance")).toContainText("23");

  const me = (await (await request.get("/api/me", { headers: userHeaders(userId) })).json()) as {
    quota: { balance: number } | null;
  };
  expect(me.quota?.balance).toBe(23);

  await userPage.reload();
  await expect(userPage.getByTestId("credits-pill")).toContainText("23");
  await ctx.close();
});

test("non-admins cannot grant credits", async ({ request }) => {
  const userId = uniqueUser("nogrant");
  const res = await request.post(`/api/admin/users/${userId}/credits`, {
    headers: userHeaders(userId),
    data: { add: 10 },
  });
  expect(res.status()).toBe(403);
});
