import { MeshGradient } from "@paper-design/shaders-react";
import { useEffect, useState } from "react";
import { shouldSkipShader } from "../lib/gpu";
import { useTheme } from "../state/prefs";

const GRAIN =
  "url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='200' height='200'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='2' stitchTiles='stitch'/><feColorMatrix values='0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 0 0 0 1 0'/></filter><rect width='100%' height='100%' filter='url(%23n)'/></svg>\")";

const DARK = ["#0F2A33", "#2B1A12", "#09090A", "#0B3330"];
const LIGHT = ["#E9E2D2", "#F0DCCB", "#F2EEE6", "#D5E6E0"];

function useReducedMotion(): boolean {
  const [r, setR] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  useEffect(() => {
    const m = window.matchMedia("(prefers-reduced-motion: reduce)");
    const on = () => setR(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return r;
}

function useHidden(): boolean {
  const [h, setH] = useState(() => document.visibilityState === "hidden");
  useEffect(() => {
    const on = () => setH(document.visibilityState === "hidden");
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);
  return h;
}

export function Background() {
  const { theme } = useTheme();
  const reduced = useReducedMotion();
  const hidden = useHidden();
  const [staticOnly] = useState(shouldSkipShader);
  const dark = theme === "dark";
  const palette = dark ? DARK : LIGHT;
  return (
    <div
      aria-hidden
      style={{ position: "fixed", inset: 0, zIndex: 0, pointerEvents: "none", background: "var(--ink-0)" }}
    >
      {staticOnly ? (
        <div
          data-testid="bg-static"
          style={{
            position: "absolute",
            inset: 0,
            opacity: dark ? 1 : 0.8,
            background: `radial-gradient(ellipse 70% 60% at 25% 20%, ${palette[0]}, transparent 70%), radial-gradient(ellipse 60% 60% at 80% 85%, ${palette[3]}, transparent 70%), linear-gradient(135deg, ${palette[1]}, ${palette[2]})`,
          }}
        />
      ) : (
        <MeshGradient
          colors={palette}
          distortion={0.35}
          swirl={0.15}
          speed={reduced || hidden ? 0 : 0.08}
          minPixelRatio={1}
          maxPixelCount={1280 * 720}
          style={{ position: "absolute", inset: 0, width: "100%", height: "100%", opacity: dark ? 1 : 0.8 }}
        />
      )}
      <div
        style={{
          position: "absolute",
          inset: 0,
          backgroundImage: GRAIN,
          opacity: "var(--grain-opacity)",
          mixBlendMode: dark ? "screen" : "multiply",
        }}
      />
      <div
        style={{
          position: "absolute",
          inset: 0,
          background: "radial-gradient(ellipse 85% 75% at 50% 45%, transparent 40%, var(--ink-0) 100%)",
        }}
      />
    </div>
  );
}
