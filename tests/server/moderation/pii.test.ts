import { describe, expect, it } from "vitest";
import { detectPii, isValidIban, isValidTckn } from "../../../src/server/moderation/pii";

describe("pii detector", () => {
  it("validates Turkish national ID (TCKN) checksums", () => {
    expect(isValidTckn("10000000146")).toBe(true);
    expect(isValidTckn("10000000147")).toBe(false);
    expect(isValidTckn("01234567890")).toBe(false);
    expect(isValidTckn("1234567890")).toBe(false);
  });

  it("validates TR IBAN mod 97", () => {
    expect(isValidIban("TR33 0006 1005 1978 6457 8413 26")).toBe(true);
    expect(isValidIban("TR33 0006 1005 1978 6457 8413 27")).toBe(false);
  });

  it("finds emails", () => {
    expect(detectPii(["bana ali.veli+x@ornek.com.tr adresinden ulasin"])).toEqual(["email"]);
  });

  it.each([
    "0532 123 45 67",
    "05321234567",
    "+90 532 123 45 67",
    "+905321234567",
    "0 (532) 123 45 67",
    "532 123 45 67",
    "0212 555 12 34",
  ])("finds phone %s", (p) => {
    expect(detectPii([`ara: ${p}`])).toContain("phone");
  });

  it("finds a valid TCKN and a valid IBAN, and reports each kind once", () => {
    expect(detectPii(["TC: 10000000146", "baska 10000000146"])).toEqual(["tckn"]);
    expect(detectPii(["IBAN TR33 0006 1005 1978 6457 8413 26"])).toEqual(["iban"]);
    expect(detectPii(["TR330006100519786457841326"])).toEqual(["iban"]);
  });

  it("counts TCKN only with a context word nearby", () => {
    expect(detectPii(["T.C. Kimlik No: 10000000146"])).toEqual(["tckn"]);
    expect(detectPii(["TCKN 10000000146"])).toEqual(["tckn"]);
    expect(detectPii(["10000000146 (TC)"])).toEqual(["tckn"]);
  });

  it("still flags real addresses next to example ones", () => {
    expect(detectPii(["user@example.com ve ali@firma.com.tr"])).toEqual(["email"]);
  });

  it("scans a huge single token in linear time", () => {
    for (const big of ["a".repeat(200_000), `${"a.".repeat(100_000)}`, `${"a@".repeat(50_000)}`, "@".repeat(200_000)]) {
      const t0 = performance.now();
      detectPii([big]);
      expect(performance.now() - t0).toBeLessThan(200);
    }
  });

  it("reports several kinds sorted", () => {
    expect(detectPii(["a@b.co", "kimlik 10000000146"])).toEqual(["email", "tckn"]);
  });

  it.each([
    "1923 yilinda Cumhuriyet ilan edildi",
    "Fiyat 1.299,90 TL, indirimle 999 TL",
    "2024-2025 sezonu",
    "Nüfus 85279553 kişi",
    "12345678901 invalid checksum",
    "pi sayisi 3.14159265358979",
    "Saat 12:30 ile 14:45 arasi",
    "Kod: 1000 2000 3000 4000",
    "version 1.2.3 release",
    "@kullanici ve ornek@",
    "Tel kodu 0212 gibi alan kodlari",
    "TR33 0006 1005 1978 6457 8413 27",
    "git clone git@github.com:org/repo.git",
    "mail to user@example.com or a@sub.example.org",
    "user@host.test and x@foo.invalid and me@localhost",
    "10000000146",
    "Siparis no 10000000146 onaylandi",
    "ref 910000000146 ve 100000001461",
    "+12 345 678",
    "toplam 12 + 12 345 678 degil",
    "DE89 3704 0044 0532 0130 00",
    "GB82 WEST 1234 5698 7654 32",
  ])("no false positive on %s", (text) => {
    expect(detectPii([text])).toEqual([]);
  });
});
