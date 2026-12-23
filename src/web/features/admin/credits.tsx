import { useCallback, useState, type FormEvent } from "react";
import { toast } from "sonner";
import type { AdminUserItem } from "../../../shared/contracts";
import { getAdminUsers, grantAdminCredits } from "../../api/client";
import { BTN_GHOST, BTN_PRIMARY, GHOST_STYLE, INPUT_CLASS, PRIMARY_STYLE } from "../../components/ui";
import { useI18n } from "../../state/prefs";

export const MAX_GRANT = 1000;

export function parseGrant(raw: string): number | null {
  if (!/^\d{1,4}$/.test(raw.trim())) return null;
  const n = Number(raw.trim());
  return n >= 1 && n <= MAX_GRANT ? n : null;
}

function UserRow({ user, onChanged }: { user: AdminUserItem; onChanged(id: string, balance: number): void }) {
  const { t } = useI18n();
  const [raw, setRaw] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ before: number; after: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const add = parseGrant(raw);
  const inputId = `credit-add-${user.id}`;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (add === null || busy) return;
    if (!window.confirm(t("admin.credits.confirm", { n: add }))) return;
    setBusy(true);
    setFailed(false);
    try {
      const r = await grantAdminCredits(user.id, add);
      setResult(r);
      setRaw("");
      onChanged(user.id, r.after);
    } catch {
      setFailed(true);
      toast.error(t("admin.credits.failed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <li
      data-testid="admin-user"
      data-user-id={user.id}
      className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border px-5 py-4"
      style={{ borderColor: "var(--hairline)", background: "var(--ink-0)" }}
    >
      <div className="min-w-0 flex-1">
        <p className="truncate text-[16px]">{user.email ?? user.id}</p>
        <p className="mt-1 break-all font-mono text-[12px]" style={{ color: "var(--muted)" }}>
          {user.id}
          {user.bannedAt ? ` | ${t("admin.credits.banned")}` : ""}
        </p>
        <p data-testid="admin-user-balance" className="mt-1 font-mono text-[13px]">
          {t("admin.credits.balance", { n: user.balance })}
        </p>
      </div>
      <form onSubmit={(e) => void submit(e)} className="flex flex-wrap items-end gap-2">
        <label htmlFor={inputId} className="flex flex-col gap-1 text-[13px]">
          {t("admin.credits.add")}
          <input
            id={inputId}
            data-testid="admin-credit-add"
            inputMode="numeric"
            value={raw}
            aria-invalid={raw !== "" && add === null}
            aria-describedby={raw !== "" && add === null ? `${inputId}-err` : undefined}
            onChange={(e) => setRaw(e.target.value)}
            className={INPUT_CLASS}
          />
        </label>
        <button
          type="submit"
          data-testid="admin-credit-submit"
          disabled={busy || add === null}
          className={BTN_PRIMARY}
          style={PRIMARY_STYLE}
        >
          {t("admin.credits.addBtn")}
        </button>
        {raw !== "" && add === null && (
          <p id={`${inputId}-err`} role="alert" className="basis-full text-[12px]" style={{ color: "var(--ember)" }}>
            {t("admin.credits.invalid")}
          </p>
        )}
      </form>
      <p
        role="status"
        aria-live="polite"
        data-testid="admin-credit-result"
        className="basis-full font-mono text-[13px]"
      >
        {result ? t("admin.credits.result", { before: result.before, after: result.after }) : ""}
        {failed ? t("admin.credits.failed") : ""}
      </p>
    </li>
  );
}

export function CreditsPanel() {
  const { t } = useI18n();
  const [q, setQ] = useState("");
  const [items, setItems] = useState<AdminUserItem[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  const load = useCallback(async (query: string, after: string | null) => {
    setBusy(true);
    setError(false);
    try {
      const r = await getAdminUsers({ q: query, cursor: after });
      setItems((prev) => (after ? [...(prev ?? []), ...r.items] : r.items));
      setCursor(r.nextCursor);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }, []);

  const search = (e: FormEvent) => {
    e.preventDefault();
    void load(q, null);
  };

  const changed = (id: string, balance: number) =>
    setItems((prev) => (prev ?? []).map((u) => (u.id === id ? { ...u, balance } : u)));

  return (
    <section
      data-testid="admin-credits"
      aria-labelledby="admin-credits-title"
      className="mt-8 rounded-2xl border px-5 py-5"
      style={{ borderColor: "var(--hairline)" }}
    >
      <h2 id="admin-credits-title" style={{ fontFamily: '"Instrument Serif", serif', fontSize: 28, fontWeight: 400 }}>
        {t("admin.credits.title")}
      </h2>
      <form onSubmit={search} role="search" className="mt-4 flex flex-wrap items-end gap-3">
        <label className="flex min-w-[220px] flex-1 flex-col gap-1 text-[13px]">
          {t("admin.credits.search")}
          <input
            data-testid="admin-user-search"
            type="search"
            maxLength={200}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            className={INPUT_CLASS}
          />
        </label>
        <button
          type="submit"
          data-testid="admin-user-search-submit"
          disabled={busy}
          className={BTN_GHOST}
          style={GHOST_STYLE}
        >
          {t("admin.credits.searchBtn")}
        </button>
      </form>
      {error && (
        <p role="alert" className="mt-4" style={{ color: "var(--muted)" }}>
          {t("admin.credits.loadFailed")}
        </p>
      )}
      {items !== null && items.length === 0 && !error && (
        <p data-testid="admin-users-empty" className="mt-4" style={{ color: "var(--muted)" }}>
          {t("admin.credits.none")}
        </p>
      )}
      <ul className="mt-4 flex flex-col gap-3">
        {(items ?? []).map((u) => (
          <UserRow key={u.id} user={u} onChanged={changed} />
        ))}
      </ul>
      {cursor !== null && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void load(q, cursor)}
          className={`${BTN_GHOST} mt-3`}
          style={GHOST_STYLE}
        >
          {t("admin.credits.more")}
        </button>
      )}
    </section>
  );
}
