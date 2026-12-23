import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { isSafeHref, Markdown, parseBlocks } from "../../../src/web/legal/markdown";
import { CONTACT_EMAIL } from "../../../src/web/components/Footer";
import { LEGAL_PAGES } from "../../../src/web/legal/pages";

const html = (source: string) => renderToStaticMarkup(createElement(Markdown, { source }));

describe("markdown renderer", () => {
  it("renders headings", () => {
    const out = html("# A\n\n## B\n\n### C");
    expect(out).toContain("<h1");
    expect(out).toContain("<h2");
    expect(out).toContain("<h3");
  });
  it("renders paragraphs, bold and italic", () => {
    const out = html("one **two** and *three*\ncontinued");
    expect(out).toContain("<p");
    expect(out).toContain("<strong>two</strong>");
    expect(out).toContain("<em>three</em>");
    expect(out).toContain("continued");
  });
  it("renders unordered and ordered lists", () => {
    const out = html("- a\n- b\n\n1. x\n2. y");
    expect(out).toContain("<ul");
    expect(out).toContain("<ol");
    expect(out.match(/<li>/g)?.length).toBe(4);
  });
  it("renders a blockquote", () => {
    expect(html("> hi")).toContain("<blockquote");
  });
  it("renders safe links", () => {
    const out = html("[a](https://x.test/p) [b](mailto:a@b.co) [c](/gizlilik)");
    expect(out).toContain('href="https://x.test/p"');
    expect(out).toContain('href="mailto:a@b.co"');
    expect(out).toContain('href="/gizlilik"');
  });
  it("renders unsafe links as text", () => {
    const out = html("[x](javascript:alert(1)) [y](//evil.test) [z](data:text/html,1)");
    expect(out).not.toContain("<a");
    expect(out).not.toContain("href=");
    expect(out).toContain("x");
  });
  it("does not pass raw html through", () => {
    const out = html("<script>alert(1)</script>\n\n- <img src=x onerror=1>");
    expect(out).not.toContain("<script>");
    expect(out).not.toContain("<img");
    expect(out).toContain("&lt;script&gt;");
  });
  it("classifies hrefs", () => {
    expect(isSafeHref("http://a.b")).toBe(true);
    expect(isSafeHref("/x")).toBe(true);
    expect(isSafeHref("//x")).toBe(false);
    expect(isSafeHref("javascript:1")).toBe(false);
    expect(isSafeHref("")).toBe(false);
  });
  it("parses blocks", () => {
    expect(parseBlocks("# T\n\ntext")).toEqual([
      { kind: "heading", level: 1, text: "T" },
      { kind: "paragraph", text: "text" },
    ]);
  });
});

describe("legal pages", () => {
  const entries = Object.entries(LEGAL_PAGES);

  it.each(entries)("%s has no draft banner or placeholders", (_id, src) => {
    expect(src).not.toContain("TASLAK");
    expect(src).not.toContain("DOLDURULACAK");
    expect(src).not.toMatch(/^>/m);
  });
  it.each(entries)("%s has the date, controller and contact", (_id, src) => {
    expect(src).toContain("Son güncelleme: 12 Aralık 2026");
    expect(src).toContain("Halil İbrahim Kutmur");
    expect(src).toContain(CONTACT_EMAIL);
    expect(src).toContain("AGPL-3.0");
  });
  it("the terms cover the required sections", () => {
    const terms = LEGAL_PAGES["kullanim-sartlari"];
    for (const h of [
      "Ücretsiz hizmet ve garanti yok",
      "Sorumluluğun sınırlandırılması",
      "Hizmette değişiklik ve sonlandırma",
      "Yaş sınırı",
      "Kullanıcı içeriği ve galeri",
    ]) {
      expect(terms).toContain(`## ${h}`);
    }
    expect(terms).toContain("18 yaşını");
  });
  it("privacy and KVKK name the recipients and the cross-border consent", () => {
    for (const id of ["gizlilik", "kvkk"] as const) {
      const src = LEGAL_PAGES[id];
      for (const name of ["Google", "Clerk", "Cloudflare", "Sentry", "Heroku", "EVREN", "Simple Analytics"]) {
        expect(src).toContain(name);
      }
      expect(src).toContain("açık rıza");
      expect(src).toContain("30 gün");
    }
    expect(LEGAL_PAGES.kvkk).toContain("madde 11");
  });
});
