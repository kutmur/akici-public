export const BTN_PRIMARY =
  "inline-flex h-10 items-center justify-center rounded-full px-5 text-[14px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-[var(--ember)] disabled:cursor-not-allowed disabled:opacity-40";
export const BTN_GHOST = `${BTN_PRIMARY} border`;
export const PRIMARY_STYLE = { background: "var(--ember)", color: "var(--ink-0)" } as const;
export const GHOST_STYLE = { borderColor: "var(--hairline-strong, rgba(255,255,255,0.18))" } as const;
export const INPUT_CLASS =
  "h-11 w-full rounded-xl border bg-transparent px-4 text-[15px] outline-none focus-visible:ring-2 focus-visible:ring-[var(--ember)]";
export const DIALOG_OVERLAY = "fixed inset-0 z-40 bg-black/60";
export const DIALOG_CONTENT =
  "glass fixed left-1/2 top-1/2 z-50 w-[min(92vw,520px)] -translate-x-1/2 -translate-y-1/2 max-h-[calc(100dvh-2rem)] overflow-y-auto p-7";
