import { describe, expect, it } from "vitest";
import { shouldBoot } from "../../src/app/boot";

describe("shouldBoot", () => {
  it("refuses opaque origins", () => {
    expect(shouldBoot("null")).toBe(false);
  });
  it("boots for real origins", () => {
    expect(shouldBoot("https://akici.example")).toBe(true);
    expect(shouldBoot("http://localhost:5173")).toBe(true);
  });
});
