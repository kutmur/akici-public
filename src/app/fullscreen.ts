export function setupFullscreen(box: HTMLElement, button: HTMLButtonElement): void {
  const native = typeof box.requestFullscreen === "function" && document.fullscreenEnabled !== false;
  let pseudo = false;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;

  const active = () => document.fullscreenElement === box || pseudo;
  const wake = () => {
    box.classList.remove("idle");
    clearTimeout(idleTimer);
    if (active()) idleTimer = setTimeout(() => box.classList.add("idle"), 2500);
  };
  const sync = () => {
    button.textContent = active() ? "Tam ekrandan çık" : "Tam ekran";
    box.classList.toggle("is-pseudo-fullscreen", pseudo);
    wake();
  };
  const enter = async () => {
    if (native) {
      try {
        await box.requestFullscreen();
        return;
      } catch {}
    }
    pseudo = true;
    sync();
  };
  const exit = async () => {
    if (pseudo) {
      pseudo = false;
      sync();
    } else if (document.fullscreenElement) await document.exitFullscreen();
  };
  const toggle = () => void (active() ? exit() : enter());

  button.addEventListener("click", toggle);
  document.addEventListener("fullscreenchange", sync);
  box.addEventListener("pointermove", wake);
  box.addEventListener("focusin", wake);
  box.addEventListener("keydown", wake);
  document.addEventListener("keydown", (e) => {
    const t = e.target as HTMLElement;
    if (e.key === "Escape" && pseudo) void exit();
    if (e.key === "f" && !e.ctrlKey && !e.metaKey && !e.altKey && !/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) {
      toggle();
    }
  });
}
