import { useAuthApi } from "../auth/context";
import { useMe } from "../state/me";
import { navigate } from "../state/nav";
import { useI18n } from "../state/prefs";
import { CreditsPill } from "./CreditsPill";
import { LangSwitch } from "./LangSwitch";
import { ThemeToggle } from "./ThemeToggle";
import { UserMenu } from "./UserMenu";

function NavLink({ to, label, testid }: { to: string; label: string; testid: string }) {
  return (
    <a
      href={to}
      data-testid={testid}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        navigate(to);
      }}
      className="rounded-full px-3 py-1.5 text-[14px] no-underline opacity-80 transition-opacity hover:opacity-100"
      style={{ color: "var(--bone)" }}
    >
      {label}
    </a>
  );
}

export function TopBar() {
  const { t } = useI18n();
  const auth = useAuthApi();
  const { me } = useMe();
  const isAdmin = auth.isSignedIn && me?.user?.role === "admin";
  return (
    <header className="relative z-20 flex min-h-16 flex-wrap items-center justify-between gap-y-1 px-4 py-2 sm:h-16 sm:flex-nowrap sm:px-8 sm:py-0">
      <a
        href="/"
        onClick={(e) => {
          e.preventDefault();
          navigate("/");
        }}
        className="flex no-underline"
        style={{ color: "var(--bone)" }}
      >
        <span className="font-display italic" style={{ fontSize: 26, lineHeight: 1 }}>
          {t("brand.wordmark")}
        </span>
      </a>
      <div className="flex flex-wrap items-center justify-end gap-1.5 sm:flex-nowrap sm:gap-2.5">
        <nav className="flex items-center gap-1" aria-label="main">
          <NavLink to="/galeri" label={t("nav.gallery")} testid="nav-gallery" />
          {auth.isSignedIn && <NavLink to="/anlatimlarim" label={t("nav.mine")} testid="nav-mine" />}
          {isAdmin && <NavLink to="/admin" label={t("nav.admin")} testid="nav-admin" />}
        </nav>
        <LangSwitch />
        <ThemeToggle />
        <CreditsPill />
        <UserMenu />
      </div>
    </header>
  );
}
