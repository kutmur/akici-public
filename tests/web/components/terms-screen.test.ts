import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { translate } from "../../../src/web/i18n";

vi.mock("../../../src/web/auth/config", () => ({ useConfig: () => ({ termsVersion: "2026-12-v2" }) }));
vi.mock("../../../src/web/state/me", () => ({ useMe: () => ({ me: null, refresh: async () => undefined }) }));
vi.mock("../../../src/web/state/prefs", () => ({
  useI18n: () => ({ lang: "tr", setLang: () => undefined, t: (k: never) => translate("tr", k) }),
}));

const { TermsScreen } = await import("../../../src/web/components/TermsScreen");

describe("TermsScreen", () => {
  const html = renderToStaticMarkup(createElement(TermsScreen));

  it("renders three separate unchecked checkboxes", () => {
    const boxes = html.match(/<input[^>]*type="checkbox"[^>]*>/g) ?? [];
    expect(boxes).toHaveLength(3);
    for (const id of ["terms", "transfer", "adult"]) expect(html).toContain(`data-testid="terms-check-${id}"`);
    for (const b of boxes) expect(b).not.toContain("checked");
  });

  it("keeps the accept button disabled until all are checked", () => {
    const button = /<button[^>]*data-testid="terms-accept"[^>]*>/.exec(html)?.[0] ?? "";
    expect(button).toContain("disabled");
  });

  it("links the three legal pages and states the explicit consent", () => {
    for (const href of ["/kullanim-sartlari", "/gizlilik", "/kvkk"]) expect(html).toContain(`href="${href}"`);
    expect(html).toContain("açık rıza");
    expect(html).toContain("18 yaşından büyüğüm");
  });
});
