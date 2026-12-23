import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadFixtureXml } from "../../src/server/fakes/fake-llm";

describe("fake fixture", () => {
  it("inlined TS export equals fixture-explainer.xml (run npm run gen:fixture if this fails)", () => {
    const xml = readFileSync(new URL("../../src/server/fakes/fixture-explainer.xml", import.meta.url), "utf8");
    expect(loadFixtureXml()).toBe(xml);
  });
});
