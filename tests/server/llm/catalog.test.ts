import { describe, expect, it } from "vitest";
import {
  buildCatalog,
  describeModels,
  isExplicitEvren,
  isKnownModel,
  labelOf,
  labOf,
  orderProviders,
  plannedModel,
} from "../../../src/server/llm/catalog";
import type { RouterProvider } from "../../../src/server/llm/router";

const client = { complete: async () => ({}) as never };
const real: RouterProvider[] = [
  { id: "gemini", model: "gemini-3.6-flash", client },
  { id: "evren", model: "qwen3.8-flash-next", client },
  { id: "evren", model: "deepseek-v4.1-flash", client },
  { id: "evren", model: "glm-5.3", client },
];
const catalog = buildCatalog({
  geminiModel: "gemini-3.6-flash",
  evrenModels: ["qwen3.8-flash-next", "deepseek-v4.1-flash", "glm-5.3"],
  evrenAvailable: true,
});
const names = (r: { providers: RouterProvider[] }) => r.providers.map((p) => p.model);

describe("model catalog", () => {
  it("allowlists only configured models", () => {
    expect(isKnownModel(catalog, "glm-5.3")).toBe(true);
    expect(isKnownModel(catalog, "gemini-3.6-flash")).toBe(true);
    expect(isKnownModel(catalog, "gpt-9")).toBe(false);
  });
  it("tags every model with its lab and logo", () => {
    const info = describeModels(catalog, false);
    expect(info.models.map((m) => [m.id, m.lab, m.logo])).toEqual([
      ["gemini-3.6-flash", "Google", "gemini-color"],
      ["qwen3.8-flash-next", "Alibaba Qwen", "qwen-color"],
      ["deepseek-v4.1-flash", "DeepSeek", "deepseek-color"],
      ["glm-5.3", "Z.ai", "zai"],
    ]);
  });
  it("labels gemma-4-31b as a Google DeepMind model with a monogram logo", () => {
    expect(labelOf("gemma-4-31b")).toBe("Gemma 4 31B");
    expect(labOf("gemma-4-31b")).toEqual({ lab: "Google DeepMind", logo: "gemma" });
    const c = buildCatalog({ geminiModel: "gemini-3.6-flash", evrenModels: ["gemma-4-31b"], evrenAvailable: true });
    expect(describeModels(c, false).models.at(-1)).toMatchObject({
      id: "gemma-4-31b",
      provider: "evren",
      label: "Gemma 4 31B",
      speed: "medium",
      available: true,
    });
  });
  it("gives an unknown id an empty lab and logo", () => {
    expect(labOf("mystery-1")).toEqual({ lab: "", logo: "" });
  });
  it("hides EVREN options without an EVREN key", () => {
    const c = buildCatalog({ geminiModel: "gemini-3.6-flash", evrenModels: ["glm-5.3"], evrenAvailable: false });
    expect(isKnownModel(c, "glm-5.3")).toBe(false);
    expect(describeModels(c, true).geminiAvailable).toBe(true);
  });
  it("keeps Gemini available when capped but no EVREN can take over", () => {
    const c = buildCatalog({ geminiModel: "gemini-3.6-flash", evrenModels: [], evrenAvailable: true });
    expect(describeModels(c, true).defaultModel).toBe("gemini-3.6-flash");
  });
  it("keeps Gemini available when capped and the catalog claims EVREN but lists no EVREN model", () => {
    const c = { gemini: { id: "gemini-3.6-flash", label: "Gemini 3.6 Flash" }, evren: [], evrenAvailable: true };
    expect(describeModels(c, true)).toMatchObject({ geminiAvailable: true, defaultModel: "gemini-3.6-flash" });
  });
  it("defaults to the first EVREN model when Gemini is capped", () => {
    expect(describeModels(catalog, true).defaultModel).toBe("qwen3.8-flash-next");
    expect(describeModels(catalog, false).defaultModel).toBe("gemini-3.6-flash");
  });
});

describe("orderProviders", () => {
  it("keeps the configured order by default", () => {
    expect(names(orderProviders(real, catalog, { exact: true }))).toEqual(real.map((p) => p.model));
  });
  it("puts an explicit EVREN pick first, then the remaining EVREN models, with no Gemini tail", () => {
    const out = orderProviders(real, catalog, { requestedModel: "glm-5.3", exact: true });
    expect(names(out)).toEqual(["glm-5.3", "qwen3.8-flash-next", "deepseek-v4.1-flash"]);
    expect(out.providers.some((p) => p.id === "gemini")).toBe(false);
  });
  it("puts the selected Gemini model first and keeps the rest in order", () => {
    const out = orderProviders(real, catalog, { requestedModel: "gemini-3.6-flash", exact: true });
    expect(names(out)).toEqual(real.map((p) => p.model));
  });
  it("drops Gemini when capped and reports it", () => {
    const out = orderProviders(real, catalog, {
      requestedModel: "qwen3.8-flash-next",
      geminiCapped: true,
      exact: true,
    });
    expect(names(out)).toEqual(["qwen3.8-flash-next", "deepseek-v4.1-flash", "glm-5.3"]);
    expect(out.skippedGemini).toBe(true);
  });
  it("starts at the first EVREN model when Gemini was selected but is capped", () => {
    const out = orderProviders(real, catalog, { requestedModel: "gemini-3.6-flash", geminiCapped: true, exact: true });
    expect(names(out)).toEqual(["qwen3.8-flash-next", "deepseek-v4.1-flash", "glm-5.3"]);
  });
  it("matches by provider when model ids differ (fake vendors)", () => {
    const fake: RouterProvider[] = [
      { id: "gemini", model: "fake-gemini", client },
      { id: "evren", model: "fake-evren", client },
    ];
    expect(names(orderProviders(fake, catalog, { requestedModel: "glm-5.3", exact: false }))).toEqual(["fake-evren"]);
  });
});

describe("plannedModel", () => {
  it("is the requested EVREN model whether or not Gemini is capped", () => {
    expect(plannedModel(catalog, "glm-5.3", false)).toBe("glm-5.3");
    expect(plannedModel(catalog, "glm-5.3", true)).toBe("glm-5.3");
    expect(isExplicitEvren(catalog, "glm-5.3")).toBe(true);
    expect(isExplicitEvren(catalog, "gemini-3.6-flash")).toBe(false);
    expect(isExplicitEvren(catalog, undefined)).toBe(false);
  });
  it("is Gemini unless capped, then the first EVREN model", () => {
    expect(plannedModel(catalog, undefined, false)).toBe("gemini-3.6-flash");
    expect(plannedModel(catalog, "gemini-3.6-flash", false)).toBe("gemini-3.6-flash");
    expect(plannedModel(catalog, "gemini-3.6-flash", true)).toBe("qwen3.8-flash-next");
  });
  it("stays on Gemini when capped but no EVREN chain exists", () => {
    const c = buildCatalog({ geminiModel: "gemini-3.6-flash", evrenModels: ["glm-5.3"], evrenAvailable: false });
    expect(plannedModel(c, "gemini-3.6-flash", true)).toBe("gemini-3.6-flash");
  });
});
