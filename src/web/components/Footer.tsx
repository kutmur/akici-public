import { navigate } from "../state/nav";
import { useI18n } from "../state/prefs";

export const CONTACT_EMAIL = "iletisim@akicianlatici.com";

function repoUrl(): string | null {
  const v: unknown = import.meta.env.VITE_REPO_URL;
  return typeof v === "string" && /^https?:\/\//i.test(v) ? v : null;
}

const LINKS = [
  { to: "/galeri", label: "footer.gallery", id: "gallery" },
  { to: "/gizlilik", label: "footer.privacy", id: "privacy" },
  { to: "/kullanim-sartlari", label: "footer.terms", id: "terms" },
  { to: "/kvkk", label: "footer.kvkk", id: "kvkk" },
] as const;

export function Footer() {
  const { t } = useI18n();
  const repo = repoUrl();
  return (
    <footer
      data-testid="site-footer"
      className="font-mono mt-16 flex flex-wrap justify-center gap-x-5 gap-y-2 px-4 py-8 text-[12px]"
      style={{ color: "var(--bone)" }}
    >
      {LINKS.map((l) => (
        <a
          key={l.id}
          href={l.to}
          data-testid={`footer-${l.id}`}
          className="underline opacity-80 hover:opacity-100"
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
            e.preventDefault();
            navigate(l.to);
          }}
        >
          {t(l.label)}
        </a>
      ))}
      <a
        href={`mailto:${CONTACT_EMAIL}`}
        data-testid="footer-contact"
        className="underline opacity-80 hover:opacity-100"
      >
        {t("footer.contact")}
      </a>
      {repo && (
        <a
          href={repo}
          target="_blank"
          rel="noreferrer noopener"
          data-testid="footer-source"
          className="underline opacity-80 hover:opacity-100"
        >
          {t("footer.source")}
        </a>
      )}
    </footer>
  );
}
