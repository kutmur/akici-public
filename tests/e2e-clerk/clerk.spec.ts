import { clerk, setupClerkTestingToken } from "@clerk/testing/playwright";
import { expect, test, type Page } from "@playwright/test";

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim() ?? "";
  expect(value, `${name} must be set`).not.toBe("");
  return value;
}

async function acceptTermsIfShown(page: Page): Promise<void> {
  const terms = page.getByTestId("terms-modal");
  await expect(terms.or(page.getByTestId("prompt-input"))).toBeVisible();
  if (await terms.isVisible()) {
    for (const id of ["terms", "transfer", "adult"]) await page.getByTestId(`terms-check-${id}`).check();
    await page.getByTestId("terms-accept").click();
    await expect(terms).toHaveCount(0);
  }
  await expect(page.getByTestId("prompt-input")).toBeVisible();
}

async function signOut(page: Page): Promise<void> {
  await page.getByTestId("user-menu").click();
  await page.getByTestId("sign-out").click();
  await expect(page.getByTestId("landing")).toBeVisible();
  await expect(page.getByTestId("prompt-input")).toHaveCount(0);
}

test("a real Clerk admin opens the admin page, a real Clerk user generates without an invite, plays and signs out", async ({
  page,
  browser,
}) => {
  const adminEmail = requiredEnv("E2E_CLERK_ADMIN_EMAIL");
  const userEmail = requiredEnv("E2E_CLERK_USER_EMAIL");
  requiredEnv("E2E_CLERK_ADMIN_USER_ID");

  await setupClerkTestingToken({ page });
  await page.goto("/");
  await expect(page.getByTestId("landing")).toBeVisible();
  await clerk.signIn({ page, emailAddress: adminEmail });

  const me = await page.evaluate(async () => {
    const token = await (
      window as unknown as { Clerk: { session: { getToken: () => Promise<string> } } }
    ).Clerk.session.getToken();
    const res = await fetch("/api/me", { headers: { authorization: `Bearer ${token}` } });
    return { status: res.status, requestId: res.headers.get("x-request-id") };
  });
  expect(me.status).toBe(200);
  expect(me.requestId).toBeTruthy();

  await page.goto("/admin");
  await expect(page.getByTestId("admin")).toBeVisible();
  await expect(page.getByTestId("admin-invites")).toHaveCount(0);

  await page.goto("/");
  await signOut(page);

  const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  try {
    const user = await ctx.newPage();
    await setupClerkTestingToken({ page: user });
    await user.goto("/");
    await expect(user.getByTestId("landing")).toBeVisible();
    await clerk.signIn({ page: user, emailAddress: userEmail });

    const composer = user.getByTestId("prompt-input");
    await acceptTermsIfShown(user);
    await expect(composer).toBeVisible();
    await expect(user.getByTestId("invite-screen")).toHaveCount(0);

    await composer.fill("Hash tabloları nasıl çalışır?");
    await user.getByTestId("submit-button").click();
    const play = user.getByRole("link", { name: /^(Oynat|Play)$/ });
    await expect(play).toBeVisible({ timeout: 60_000 });
    await play.click();
    await expect(user.getByTestId("explainer-player")).toBeVisible();

    await user.goto("/");
    await signOut(user);
  } finally {
    await ctx.close();
  }
});
