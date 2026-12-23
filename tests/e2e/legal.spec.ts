import { expect, test } from "@playwright/test";
import { uniqueUser } from "./fixtures";

const PAGES = [
  { path: "/gizlilik", id: "privacy", heading: "Gizlilik Politikası" },
  { path: "/kullanim-sartlari", id: "terms", heading: "Kullanım Şartları" },
  { path: "/kvkk", id: "kvkk", heading: "KVKK Aydınlatma Metni" },
] as const;

for (const p of PAGES) {
  test(`legal page ${p.path} renders signed out without a draft banner`, async ({ page }) => {
    await page.goto(p.path);
    await expect(page.getByTestId("legal-page")).toBeVisible();
    await expect(page.getByTestId("legal-page")).not.toContainText("TASLAK");
    await expect(page.getByTestId("legal-page")).not.toContainText("DOLDURULACAK");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(p.heading);
    await expect(page.getByTestId("site-footer")).toBeVisible();
  });
}

test("footer links navigate to the legal pages and gallery", async ({ page }) => {
  await page.goto("/gizlilik");
  for (const p of PAGES) {
    await page.getByTestId(`footer-${p.id}`).click();
    await expect(page).toHaveURL(new RegExp(`${p.path}$`));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(p.heading);
  }
  await page.getByTestId("footer-gallery").click();
  await expect(page).toHaveURL(/\/galeri$/);
  await expect(page.getByTestId("site-footer")).toBeVisible();
  await expect(page.getByTestId("footer-contact")).toHaveAttribute("href", "mailto:iletisim@akicianlatici.com");
});

test("terms screen links open the legal pages", async ({ page }) => {
  const user = uniqueUser("legal");
  await page.goto("/");
  await expect(page.getByTestId("landing")).toBeVisible();
  await page.evaluate((id) => localStorage.setItem("akici.fakeUser", id), user);
  await page.getByTestId("sign-in").click();
  await expect(page.getByTestId("terms-modal")).toBeVisible();
  await expect(page.getByTestId("terms-accept")).toBeDisabled();
  for (const p of PAGES) {
    const popup = page.waitForEvent("popup");
    await page.locator(`[data-testid="terms-modal"] a[href="${p.path}"]`).click();
    const tab = await popup;
    await expect(tab.getByTestId("legal-page")).toBeVisible();
    await expect(tab.getByRole("heading", { level: 1 })).toHaveText(p.heading);
    await tab.close();
  }
});
