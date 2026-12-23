import { describe, expect, it } from "vitest";
import { matchPath } from "../../../src/web/state/nav";

describe("matchPath", () => {
  it("maps the known pages", () => {
    expect(matchPath("/galeri")).toEqual({ kind: "gallery" });
    expect(matchPath("/galeri/")).toEqual({ kind: "gallery" });
    expect(matchPath("/anlatimlarim")).toEqual({ kind: "mine" });
    expect(matchPath("/admin")).toEqual({ kind: "admin" });
    expect(matchPath("/a/abc-123_X")).toEqual({ kind: "explainer", slug: "abc-123_X" });
  });
  it("maps the legal pages", () => {
    expect(matchPath("/gizlilik")).toEqual({ kind: "legal", page: "gizlilik" });
    expect(matchPath("/kullanim-sartlari/")).toEqual({ kind: "legal", page: "kullanim-sartlari" });
    expect(matchPath("/kvkk")).toEqual({ kind: "legal", page: "kvkk" });
    expect(matchPath("/kvkk/x")).toEqual({ kind: "home" });
  });
  it("falls back to home", () => {
    expect(matchPath("/")).toEqual({ kind: "home" });
    expect(matchPath("/nope")).toEqual({ kind: "home" });
    expect(matchPath("/a")).toEqual({ kind: "home" });
    expect(matchPath("/a/")).toEqual({ kind: "home" });
    expect(matchPath("/a/x/y")).toEqual({ kind: "home" });
    expect(matchPath("/a/bad%20slug")).toEqual({ kind: "home" });
    expect(matchPath("/a/%E0%A4%A")).toEqual({ kind: "home" });
  });
});
