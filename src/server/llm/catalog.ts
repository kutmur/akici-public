import type { LlmModelOption, LlmModelsInfo } from "../../shared/contracts";
import type { RouterProvider } from "./router";

const LABELS: Readonly<Record<string, string>> = {
  "gemini-3.6-flash": "Gemini 3.6 Flash",
  "deepseek-v4.1-flash": "DeepSeek v4.1 Flash",
  "qwen3.8-flash-next": "Qwen 3.8 Flash",
  "glm-5.3": "GLM 5.3",
  "gemma-4-31b": "Gemma 4 31B",
};

const LABS: Readonly<Record<string, { lab: string; logo: string }>> = {
  "gemini-3.6-flash": { lab: "Google", logo: "gemini-color" },
  "qwen3.8-flash-next": { lab: "Alibaba Qwen", logo: "qwen-color" },
  "deepseek-v4.1-flash": { lab: "DeepSeek", logo: "deepseek-color" },
  "glm-5.3": { lab: "Z.ai", logo: "zai" },
  "gemma-4-31b": { lab: "Google DeepMind", logo: "gemma" },
};

const SPEEDS: Readonly<Record<string, Pick<LlmModelOption, "speed" | "etaSeconds">>> = {
  "gemini-3.6-flash": { speed: "fast", etaSeconds: [20, 20] },
  "qwen3.8-flash-next": { speed: "medium", etaSeconds: [120, 120] },
  "deepseek-v4.1-flash": { speed: "slow", etaSeconds: [300, 420] },
  "glm-5.3": { speed: "slow", etaSeconds: [300, 420] },
  "gemma-4-31b": { speed: "medium", etaSeconds: [120, 240] },
};

export interface ModelCatalog {
  gemini: { id: string; label: string } | null;
  evren: Array<{ id: string; label: string }>;
  evrenAvailable: boolean;
}

export function labOf(id: string): { lab: string; logo: string } {
  return LABS[id] ?? { lab: "", logo: "" };
}

export function labelOf(id: string): string {
  return LABELS[id] ?? id;
}

export function buildCatalog(opts: {
  geminiModel: string | null;
  evrenModels: string[];
  evrenAvailable: boolean;
}): ModelCatalog {
  return {
    gemini: opts.geminiModel ? { id: opts.geminiModel, label: labelOf(opts.geminiModel) } : null,
    evren: opts.evrenAvailable ? opts.evrenModels.map((id) => ({ id, label: labelOf(id) })) : [],
    evrenAvailable: opts.evrenAvailable && opts.evrenModels.length > 0,
  };
}

export function isKnownModel(catalog: ModelCatalog, id: string): boolean {
  return catalog.gemini?.id === id || catalog.evren.some((m) => m.id === id);
}

export function providerOfModel(catalog: ModelCatalog, id: string): "gemini" | "evren" | undefined {
  if (catalog.gemini?.id === id) return "gemini";
  return catalog.evren.some((m) => m.id === id) ? "evren" : undefined;
}

export function plannedModel(
  catalog: ModelCatalog,
  requested: string | undefined,
  geminiCapped: boolean,
): string | undefined {
  const kind = requested ? providerOfModel(catalog, requested) : undefined;
  if (requested && kind === "evren") return requested;
  const capped = geminiCapped && catalog.evrenAvailable && catalog.evren.length > 0;
  if (capped) return catalog.evren[0]!.id;
  if (catalog.gemini) return catalog.gemini.id;
  return catalog.evren[0]?.id;
}

export function isExplicitEvren(catalog: ModelCatalog, requested: string | undefined): boolean {
  return requested !== undefined && providerOfModel(catalog, requested) === "evren";
}

export function describeModels(catalog: ModelCatalog, geminiCapped: boolean): LlmModelsInfo {
  const models: LlmModelOption[] = [];
  const evrenAlternative = catalog.evrenAvailable && catalog.evren.length > 0;
  const geminiAvailable = catalog.gemini !== null && (!geminiCapped || !evrenAlternative);
  if (catalog.gemini) {
    models.push({
      id: catalog.gemini.id,
      provider: "gemini",
      label: catalog.gemini.label,
      ...labOf(catalog.gemini.id),
      available: geminiAvailable,
      ...SPEEDS[catalog.gemini.id],
    });
  }
  for (const m of catalog.evren) {
    models.push({ id: m.id, provider: "evren", label: m.label, ...labOf(m.id), available: true, ...SPEEDS[m.id] });
  }
  const first = models.find((m) => m.available);
  return { models, defaultModel: first?.id ?? null, geminiAvailable };
}

export function orderProviders(
  providers: RouterProvider[],
  catalog: ModelCatalog,
  opts: { requestedModel?: string; geminiCapped?: boolean; exact: boolean },
): { providers: RouterProvider[]; skippedGemini: boolean } {
  let list = providers;
  let skippedGemini = false;
  if (opts.geminiCapped && catalog.evrenAvailable) {
    const rest = list.filter((p) => p.id !== "gemini");
    if (rest.length > 0) {
      skippedGemini = rest.length !== list.length;
      list = rest;
    }
  }
  const want = opts.requestedModel;
  if (want) {
    const kind = providerOfModel(catalog, want);
    const first = list.find((p) => p.id === kind && (!opts.exact || p.model === want));
    if (first) list = [first, ...list.filter((p) => p !== first)];
    if (first && kind === "evren") {
      const evrenOnly = list.filter((p) => p.id !== "gemini");
      if (evrenOnly.length !== list.length) {
        skippedGemini = true;
        list = evrenOnly;
      }
    }
  }
  return { providers: list, skippedGemini };
}
