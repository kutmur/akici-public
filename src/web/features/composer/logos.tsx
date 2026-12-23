const urls: Record<string, string> = {
  "gemini-color": new URL("../../assets/logos/gemini-color.svg", import.meta.url).href,
  "deepseek-color": new URL("../../assets/logos/deepseek-color.svg", import.meta.url).href,
  "qwen-color": new URL("../../assets/logos/qwen-color.svg", import.meta.url).href,
  zai: new URL("../../assets/logos/zai.svg", import.meta.url).href,
};

const MONO = new Set(["zai"]);

const MONOGRAMS: Readonly<Record<string, string>> = { openbmb: "OB", gemma: "GM" };

export function monogram(name: string): string {
  const known = MONOGRAMS[name];
  if (known) return known;
  return name
    .replace(/-color$/, "")
    .slice(0, 2)
    .toUpperCase();
}

export function Logo({ name, size = 18 }: { name: string; size?: number }) {
  if (!name) return null;
  const src = urls[name];
  if (!src) {
    return (
      <span
        aria-hidden
        data-logo={name}
        data-logo-fallback="true"
        className="inline-flex shrink-0 items-center justify-center rounded-[6px] font-mono font-medium"
        style={{ width: size, height: size, fontSize: size * 0.46, background: "var(--ember)", color: "var(--ink-0)" }}
      >
        {monogram(name)}
      </span>
    );
  }
  return (
    <img
      src={src}
      alt=""
      aria-hidden
      data-logo={name}
      width={size}
      height={size}
      className="shrink-0"
      style={MONO.has(name) ? { filter: "var(--logo-mono-filter, none)" } : undefined}
    />
  );
}
