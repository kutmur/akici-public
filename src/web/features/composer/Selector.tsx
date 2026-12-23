import * as Dialog from "@radix-ui/react-dialog";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import * as Tooltip from "@radix-ui/react-tooltip";
import { CaretDown, Check, Lock } from "@phosphor-icons/react";
import { motion, useReducedMotion } from "motion/react";
import {
  Fragment,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type MutableRefObject,
  type PointerEvent,
} from "react";
import { useCompactPicker } from "../../lib/compact-picker";
import { Logo } from "./logos";

export interface SelectorItem {
  id: string;
  label: string;
  hint?: string;
  logo: string;
  group: string;
  groupLogo?: string;
  disabledReason?: string;
  testId: string;
}

interface Props {
  items: readonly SelectorItem[];
  value: string;
  ariaLabel: string;
  triggerTestId: string;
  describedBy?: string;
  placeholder?: string;
  onChange: (id: string) => void;
}

interface Group {
  name: string;
  logo?: string;
  items: SelectorItem[];
}

export function groupItems(items: readonly SelectorItem[]): Group[] {
  const groups: Group[] = [];
  for (const it of items) {
    const g = groups.find((x) => x.name === it.group);
    if (g) g.items.push(it);
    else groups.push({ name: it.group, logo: it.groupLogo, items: [it] });
  }
  return groups;
}

const TRIGGER_CLASS =
  "glass-pill inline-flex h-9 cursor-pointer items-center gap-2 rounded-full px-3 text-[13px] outline-none transition-colors hover:bg-bone/10 focus-visible:ring-2 focus-visible:ring-[var(--ember)]";
const TRIGGER_STYLE = { color: "var(--bone)", border: "1px solid var(--pill-border, rgba(255,255,255,0.12))" };

const TAP_SLOP = 10;
const POINTER_CLICK_WINDOW = 700;

export function Selector(props: Props) {
  const compact = useCompactPicker();
  const openRef = useRef(false);
  const previous = useRef(compact);
  const triggerRef = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (previous.current === compact) return;
    previous.current = compact;
    if (!openRef.current) return;
    openRef.current = false;
    triggerRef.current?.focus();
  }, [compact]);
  const onOpenChange = (o: boolean) => {
    openRef.current = o;
  };
  return compact ? (
    <SheetSelector {...props} triggerRef={triggerRef} onOpenChange={onOpenChange} />
  ) : (
    <MenuSelector {...props} triggerRef={triggerRef} onOpenChange={onOpenChange} />
  );
}

interface InnerProps extends Props {
  onOpenChange: (open: boolean) => void;
  triggerRef: MutableRefObject<HTMLElement | null>;
}

function SheetSelector({
  items,
  value,
  ariaLabel,
  triggerTestId,
  describedBy,
  placeholder,
  onChange,
  onOpenChange,
  triggerRef,
}: InnerProps) {
  const reduce = useReducedMotion();
  const [open, setOpenState] = useState(false);
  const setOpen = (o: boolean) => {
    setOpenState(o);
    onOpenChange(o);
  };
  const titleId = useId();
  const listRef = useRef<HTMLDivElement | null>(null);
  const active = items.find((i) => i.id === value) ?? (placeholder === undefined ? items[0] : undefined);
  const groups = groupItems(items);
  const tabbable =
    items.find((i) => i.id === value && i.disabledReason === undefined) ??
    items.find((i) => i.disabledReason === undefined);

  const rows = () =>
    Array.from(listRef.current?.querySelectorAll<HTMLElement>('[role="radio"]:not([aria-disabled="true"])') ?? []);
  const onListKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const list = rows();
    if (list.length === 0) return;
    const at = list.indexOf(document.activeElement as HTMLElement);
    let next = -1;
    if (e.key === "ArrowDown" || e.key === "ArrowRight") next = at < 0 ? 0 : (at + 1) % list.length;
    else if (e.key === "ArrowUp" || e.key === "ArrowLeft") next = at <= 0 ? list.length - 1 : at - 1;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = list.length - 1;
    if (next < 0) return;
    e.preventDefault();
    list[next]?.focus();
  };

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger
        ref={(el) => {
          triggerRef.current = el;
        }}
        data-testid={triggerTestId}
        data-value={active?.id ?? ""}
        aria-label={ariaLabel}
        aria-describedby={describedBy}
        className={TRIGGER_CLASS}
        style={TRIGGER_STYLE}
      >
        {active && <Logo name={active.logo} />}
        <span className="whitespace-nowrap">{active?.label ?? placeholder}</span>
        <CaretDown size={12} aria-hidden />
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay asChild>
          <motion.div
            data-testid="selector-backdrop"
            initial={reduce ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: reduce ? 0 : 0.18 }}
            className="fixed inset-0 z-50"
            style={{ background: "rgba(0,0,0,0.5)" }}
          />
        </Dialog.Overlay>
        <Dialog.Content
          asChild
          aria-describedby={undefined}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            (listRef.current?.querySelector<HTMLElement>('[role="radio"][tabindex="0"]') ?? null)?.focus();
          }}
        >
          <motion.div
            data-testid="selector-sheet"
            initial={reduce ? false : { y: "100%" }}
            animate={{ y: 0 }}
            transition={reduce ? { duration: 0 } : { type: "spring", stiffness: 420, damping: 40 }}
            className="fixed inset-x-0 bottom-0 z-50 flex max-h-[85dvh] flex-col rounded-t-3xl outline-none"
            style={{
              color: "var(--bone)",
              background: "var(--surface-2)",
              borderTop: "1px solid var(--pill-border, rgba(255,255,255,0.12))",
              boxShadow: "0 -12px 40px rgba(0,0,0,0.35)",
              paddingBottom: "max(16px, env(safe-area-inset-bottom))",
            }}
          >
            <div aria-hidden className="mx-auto mt-2.5 h-1 w-10 shrink-0 rounded-full bg-bone/30" />
            <Dialog.Title id={titleId} className="px-5 pb-1 pt-3 text-[15px] font-medium">
              {ariaLabel}
            </Dialog.Title>
            <div
              ref={listRef}
              role="radiogroup"
              aria-labelledby={titleId}
              onKeyDown={onListKeyDown}
              className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-1"
            >
              {groups.map((g) => (
                <Fragment key={g.name || "_"}>
                  {g.name && (
                    <div
                      role="presentation"
                      lang="en"
                      data-testid="selector-group"
                      className="flex items-center gap-2 px-3 pb-1 pt-3 font-mono text-[11px] uppercase tracking-[0.14em] opacity-60"
                    >
                      {g.logo && <Logo name={g.logo} size={14} />}
                      {g.name}
                    </div>
                  )}
                  {g.items.map((it) => {
                    const locked = it.disabledReason !== undefined;
                    const selected = it.id === value;
                    return (
                      <button
                        key={it.id}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        aria-disabled={locked || undefined}
                        tabIndex={it.id === tabbable?.id ? 0 : -1}
                        data-locked={locked ? "" : undefined}
                        data-testid={it.testId}
                        onClick={() => {
                          if (locked) return;
                          onChange(it.id);
                          setOpen(false);
                        }}
                        className="flex min-h-12 w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-[15px] outline-none active:bg-bone/10 focus-visible:ring-2 focus-visible:ring-[var(--ember)] data-[locked]:cursor-not-allowed data-[locked]:opacity-60"
                      >
                        <Logo name={it.logo} size={20} />
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span>{it.label}</span>
                          {locked && (
                            <span data-testid="selector-reason" className="text-[12px] leading-tight opacity-80">
                              {it.disabledReason}
                            </span>
                          )}
                        </span>
                        {it.hint && <span className="font-mono text-[12px] opacity-60">{it.hint}</span>}
                        <span className="inline-flex w-5 justify-center">
                          {locked ? (
                            <Lock size={16} aria-hidden />
                          ) : selected ? (
                            <Check size={18} weight="bold" aria-hidden />
                          ) : null}
                        </span>
                      </button>
                    );
                  })}
                </Fragment>
              ))}
            </div>
          </motion.div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function MenuSelector({
  items,
  value,
  ariaLabel,
  triggerTestId,
  describedBy,
  placeholder,
  onChange,
  onOpenChange,
  triggerRef,
}: InnerProps) {
  const reduce = useReducedMotion();
  const [open, setOpenState] = useState(false);
  const setOpen = (o: boolean) => {
    setOpenState(o);
    onOpenChange(o);
  };
  const gesture = useRef<{ id: number; x: number; y: number } | null>(null);
  const lastPointerAt = useRef(Number.NEGATIVE_INFINITY);
  const onTriggerPointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.pointerType !== "mouse") e.preventDefault();
    if (!e.isPrimary || e.button !== 0) return;
    lastPointerAt.current = performance.now();
    if (e.pointerType === "mouse") {
      gesture.current = null;
      return;
    }
    gesture.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
  };
  const onTriggerPointerUp = (e: PointerEvent<HTMLButtonElement>) => {
    const g = gesture.current;
    if (!g || g.id !== e.pointerId) return;
    gesture.current = null;
    lastPointerAt.current = performance.now();
    if (Math.hypot(e.clientX - g.x, e.clientY - g.y) > TAP_SLOP) return;
    e.currentTarget.focus();
    setOpen(!open);
  };
  const onTriggerClick = (e: MouseEvent<HTMLButtonElement>) => {
    if (e.detail !== 0) return;
    if (performance.now() - lastPointerAt.current < POINTER_CLICK_WINDOW) return;
    setOpen(!open);
  };
  const active = items.find((i) => i.id === value) ?? (placeholder === undefined ? items[0] : undefined);
  const groups = groupItems(items);
  return (
    <Dropdown.Root open={open} onOpenChange={setOpen}>
      <Dropdown.Trigger
        ref={(el) => {
          triggerRef.current = el;
        }}
        data-testid={triggerTestId}
        data-value={active?.id ?? ""}
        aria-label={ariaLabel}
        aria-describedby={describedBy}
        className={TRIGGER_CLASS}
        style={TRIGGER_STYLE}
        onPointerDown={onTriggerPointerDown}
        onPointerUp={onTriggerPointerUp}
        onClick={onTriggerClick}
        onPointerCancel={(e) => {
          if (gesture.current?.id === e.pointerId) gesture.current = null;
        }}
      >
        {active && <Logo name={active.logo} />}
        <span className="whitespace-nowrap">{active?.label ?? placeholder}</span>
        <CaretDown size={12} aria-hidden />
      </Dropdown.Trigger>
      <Dropdown.Portal>
        <Dropdown.Content asChild side="bottom" align="start" sideOffset={8} collisionPadding={12}>
          <motion.div
            initial={reduce ? false : { opacity: 0, y: -6, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={{ type: "spring", stiffness: 420, damping: 32 }}
            className="glass z-50 min-w-[240px] max-w-[calc(100vw-24px)] rounded-2xl p-1.5 outline-none"
            style={{
              color: "var(--bone)",
              transformOrigin: "top left",
              background: "color-mix(in srgb, var(--surface-2) 90%, transparent)",
            }}
          >
            <Tooltip.Provider delayDuration={150}>
              <Dropdown.RadioGroup
                value={value}
                onValueChange={(id) => {
                  if (items.find((i) => i.id === id)?.disabledReason !== undefined) return;
                  onChange(id);
                }}
              >
                {groups.map((g) => (
                  <Dropdown.Group key={g.name || "_"}>
                    {g.name && (
                      <Dropdown.Label
                        lang="en"
                        data-testid="selector-group"
                        className="flex items-center gap-2 px-2.5 pb-1 pt-2 font-mono text-[10px] uppercase tracking-[0.14em] opacity-60"
                      >
                        {g.logo && <Logo name={g.logo} size={14} />}
                        {g.name}
                      </Dropdown.Label>
                    )}
                    {g.items.map((it) => {
                      const locked = it.disabledReason !== undefined;
                      const row = (
                        <Dropdown.RadioItem
                          key={it.id}
                          value={it.id}
                          aria-disabled={locked || undefined}
                          data-locked={locked ? "" : undefined}
                          onSelect={locked ? (e) => e.preventDefault() : undefined}
                          data-testid={it.testId}
                          className="flex items-center gap-2.5 rounded-xl px-2.5 py-2 text-[13px] outline-none data-[highlighted]:bg-bone/10 data-[locked]:cursor-not-allowed data-[locked]:opacity-60"
                          style={{ cursor: locked ? "not-allowed" : "pointer" }}
                        >
                          <Logo name={it.logo} size={16} />
                          <span className="flex min-w-0 flex-1 flex-col">
                            <span className="whitespace-nowrap">{it.label}</span>
                            {locked && (
                              <span data-testid="selector-reason" className="text-[11px] leading-tight opacity-70">
                                {it.disabledReason}
                              </span>
                            )}
                          </span>
                          {it.hint && (
                            <span className="whitespace-nowrap font-mono text-[11px] opacity-60">{it.hint}</span>
                          )}
                          {locked ? (
                            <Lock size={12} aria-hidden />
                          ) : (
                            <span className="inline-flex w-3.5 justify-center">
                              <Dropdown.ItemIndicator>
                                <Check size={14} weight="bold" aria-hidden />
                              </Dropdown.ItemIndicator>
                            </span>
                          )}
                        </Dropdown.RadioItem>
                      );
                      if (!locked) return row;
                      return (
                        <Tooltip.Root key={it.id}>
                          <Tooltip.Trigger asChild>{row}</Tooltip.Trigger>
                          <Tooltip.Portal>
                            <Tooltip.Content
                              side="right"
                              align="center"
                              sideOffset={8}
                              collisionPadding={12}
                              data-testid="selector-tooltip"
                              className="glass z-[60] max-w-[220px] rounded-xl px-3 py-2 text-[12px]"
                              style={{ color: "var(--bone)" }}
                            >
                              {it.disabledReason}
                            </Tooltip.Content>
                          </Tooltip.Portal>
                        </Tooltip.Root>
                      );
                    })}
                  </Dropdown.Group>
                ))}
              </Dropdown.RadioGroup>
            </Tooltip.Provider>
          </motion.div>
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
  );
}
