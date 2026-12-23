import * as Tooltip from "@radix-ui/react-tooltip";
import { AnimatePresence, motion } from "motion/react";
import { useAuthApi } from "../auth/context";
import { isLow, remainingFor } from "../lib/quota";
import { useMe } from "../state/me";
import { useI18n } from "../state/prefs";

export function CreditsPill() {
  const auth = useAuthApi();
  const { me } = useMe();
  const { t } = useI18n();
  const balance = remainingFor(me?.quota);
  const low = isLow(balance);
  if (!auth.isSignedIn) return null;
  const pill = (
    <div
      data-testid="credits-pill"
      className="glass relative z-[2] flex h-9 items-center gap-2 px-3.5"
      style={{
        ["--glass-radius" as string]: "999px",
        boxShadow: low ? "0 0 0 1px var(--ember), inset 0 1px 18px -6px var(--glass-inner)" : undefined,
      }}
    >
      <span className="relative z-[2] flex items-baseline gap-1.5">
        {balance === null ? (
          <span className="font-mono inline-block h-3 w-24 rounded-full" style={{ background: "var(--hairline)" }} />
        ) : (
          <span
            className="font-mono relative inline-block overflow-hidden text-center"
            style={{ height: "1.3em", color: "var(--bone)", fontSize: 13 }}
          >
            <AnimatePresence mode="popLayout" initial={false}>
              <motion.span
                key={balance}
                className="inline-block"
                initial={{ y: "100%", opacity: 0 }}
                animate={{ y: 0, opacity: 1 }}
                exit={{ y: "-100%", opacity: 0 }}
                transition={{ type: "spring", stiffness: 260, damping: 26 }}
              >
                {t("credits.pill", { n: balance })}
              </motion.span>
            </AnimatePresence>
          </span>
        )}
      </span>
    </div>
  );
  if (!low) return pill;
  return (
    <Tooltip.Provider delayDuration={150}>
      <Tooltip.Root>
        <Tooltip.Trigger asChild>{pill}</Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content className="tooltip-content" sideOffset={8}>
            {t("credits.low")}
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  );
}
