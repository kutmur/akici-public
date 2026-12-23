const sources = import.meta.glob("/explainers/*.xml", { query: "?raw", import: "default" }) as Record<
  string,
  () => Promise<string>
>;

export const DEFAULT_EXPLAINER = "how-the-player-works";

const nameOf = (path: string) => path.replace(/^.*\//, "").replace(/\.xml$/, "");
const byName = new Map(Object.entries(sources).map(([path, load]) => [nameOf(path), load]));

export function explainerNames(): string[] {
  return [...byName.keys()].sort((a, b) =>
    a === DEFAULT_EXPLAINER ? -1 : b === DEFAULT_EXPLAINER ? 1 : a.localeCompare(b),
  );
}

export class UnknownExplainerError extends Error {
  constructor(readonly name: string) {
    super(`No explainer named "${name}". Available: ${explainerNames().join(", ")}`);
  }
}

export async function loadExplainerSource(name: string): Promise<string> {
  const load = byName.get(name);
  if (!load) throw new UnknownExplainerError(name);
  return load();
}
