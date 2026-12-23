import { motion } from "motion/react";
import { useI18n, useTheme } from "../state/prefs";

const RAYS = [0, 45, 90, 135, 180, 225, 270, 315];

export function ThemeToggle() {
  const { theme, toggle } = useTheme();
  const { t } = useI18n();
  const light = theme === "light";
  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={t(light ? "theme.toDark" : "theme.toLight")}
      className="glass relative z-[2] grid h-9 w-9 cursor-pointer place-items-center"
      style={{ ["--glass-radius" as string]: "999px" }}
    >
      <motion.svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        className="relative z-[2]"
      >
        <mask id="akici-moon-mask">
          <rect x="0" y="0" width="24" height="24" fill="white" />
          <motion.circle
            r="7"
            fill="black"
            initial={false}
            animate={{ cx: light ? 32 : 17, cy: light ? -8 : 7 }}
            transition={{ type: "spring", stiffness: 180, damping: 22 }}
          />
        </mask>
        <motion.circle
          cx="12"
          cy="12"
          fill="currentColor"
          stroke="none"
          mask="url(#akici-moon-mask)"
          initial={false}
          animate={{ r: light ? 5 : 8.5 }}
          transition={{ type: "spring", stiffness: 180, damping: 22 }}
        />
        <motion.g
          initial={false}
          animate={{ opacity: light ? 1 : 0, scale: light ? 1 : 0.4, rotate: light ? 0 : -60 }}
          style={{ originX: "12px", originY: "12px" }}
          transition={{ duration: 0.4 }}
        >
          {RAYS.map((a) => (
            <line key={a} x1="12" y1="2.6" x2="12" y2="4.4" transform={`rotate(${a} 12 12)`} />
          ))}
        </motion.g>
      </motion.svg>
    </button>
  );
}
