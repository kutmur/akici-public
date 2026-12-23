import { describe, expect, it } from "vitest";
import { isSoftwareRenderer } from "../../../src/web/lib/gpu";

describe("isSoftwareRenderer", () => {
  it("detects software rasterizers", () => {
    expect(isSoftwareRenderer("ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device), SwiftShader driver)")).toBe(true);
    expect(isSoftwareRenderer("llvmpipe (LLVM 15.0.7, 256 bits)")).toBe(true);
    expect(isSoftwareRenderer("Microsoft Basic Render Driver Software")).toBe(true);
  });
  it("accepts hardware renderers", () => {
    expect(isSoftwareRenderer("ANGLE (NVIDIA, NVIDIA GeForce RTX 3060)")).toBe(false);
    expect(isSoftwareRenderer("Apple M2")).toBe(false);
  });
  it("handles empty input", () => {
    expect(isSoftwareRenderer(null)).toBe(false);
    expect(isSoftwareRenderer(undefined)).toBe(false);
    expect(isSoftwareRenderer("")).toBe(false);
  });
});
