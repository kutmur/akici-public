import { useState } from "react";
import { useConfig } from "../auth/config";
import { acceptTerms } from "../api/client";
import { useMe } from "../state/me";
import { useI18n } from "../state/prefs";
import { BTN_PRIMARY, PRIMARY_STYLE } from "./ui";

const LINKS = [
  { href: "/kullanim-sartlari", label: "terms.link.terms" },
  { href: "/gizlilik", label: "terms.link.privacy" },
  { href: "/kvkk", label: "terms.link.kvkk" },
] as const;

const BOXES = [
  { key: "terms", label: "terms.check.terms" },
  { key: "transfer", label: "terms.check.transfer" },
  { key: "adult", label: "terms.check.adult" },
] as const;

export function TermsScreen() {
  const { t } = useI18n();
  const { termsVersion } = useConfig();
  const { me, refresh } = useMe();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const version = me?.termsVersion ?? termsVersion;
  const [checks, setChecks] = useState({ terms: false, transfer: false, adult: false });
  const complete = checks.terms && checks.transfer && checks.adult;

  const accept = async () => {
    if (busy || !complete) return;
    setBusy(true);
    setFailed(false);
    try {
      await acceptTerms({ version, termsAccepted: true, crossBorderConsent: true, adult: true });
      await refresh();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      data-testid="terms-modal"
      className="flex min-h-[70svh] flex-col items-center justify-center px-4"
      style={{ color: "var(--bone)" }}
    >
      <div className="glass w-full max-w-[520px] p-8">
        <h1 className="mb-4 text-[30px]" style={{ fontFamily: "'Instrument Serif', serif" }}>
          {t("terms.title")}
        </h1>
        <ul className="mb-5 flex list-disc flex-col gap-2 pl-5 text-[15px] leading-relaxed">
          <li>{t("terms.public")}</li>
          <li>{t("terms.prompt")}</li>
          <li>{t("terms.delete")}</li>
          <li>{t("terms.uploads")}</li>
        </ul>
        <p className="font-mono mb-6 flex flex-wrap gap-x-4 gap-y-1 text-[12px]">
          {LINKS.map((l) => (
            <a key={l.href} href={l.href} target="_blank" rel="noreferrer" className="underline">
              {t(l.label)}
            </a>
          ))}
        </p>
        <div className="mb-6 flex flex-col gap-3 text-[14px] leading-snug">
          {BOXES.map((b) => (
            <label key={b.key} className="flex cursor-pointer items-start gap-3">
              <input
                type="checkbox"
                data-testid={`terms-check-${b.key}`}
                checked={checks[b.key]}
                onChange={(e) => setChecks((c) => ({ ...c, [b.key]: e.target.checked }))}
                className="mt-1 h-4 w-4 shrink-0"
              />
              <span>{t(b.label)}</span>
            </label>
          ))}
        </div>
        {failed && (
          <p role="alert" className="mb-4 text-[14px]">
            {t("terms.error")}
          </p>
        )}
        <button
          type="button"
          data-testid="terms-accept"
          disabled={busy || !complete}
          onClick={() => void accept()}
          className={BTN_PRIMARY}
          style={PRIMARY_STYLE}
        >
          {t("terms.accept")}
        </button>
      </div>
    </section>
  );
}
