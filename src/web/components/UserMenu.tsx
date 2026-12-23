import * as Menu from "@radix-ui/react-dropdown-menu";
import { UserCircle } from "@phosphor-icons/react";
import { useAuthApi } from "../auth/context";
import { useI18n } from "../state/prefs";

const ITEM = "cursor-pointer rounded-lg px-3 py-2 text-[14px] outline-none data-[highlighted]:bg-white/10";

export function UserMenu() {
  const { t } = useI18n();
  const auth = useAuthApi();
  if (!auth.isSignedIn) return null;
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger
        data-testid="user-menu"
        aria-label={t("auth.menu")}
        className="glass relative z-[2] inline-flex h-9 w-9 items-center justify-center outline-none focus-visible:ring-2 focus-visible:ring-[var(--ember)]"
        style={{ ["--glass-radius" as string]: "999px", color: "var(--bone)" }}
      >
        <UserCircle size={20} aria-hidden className="relative z-[2]" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          align="end"
          sideOffset={8}
          className="glass z-50 min-w-[190px] p-1.5"
          style={{ color: "var(--bone)" }}
        >
          <Menu.Item data-testid="sign-out" className={ITEM} onSelect={() => void auth.signOut()}>
            {t("auth.signOut")}
          </Menu.Item>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
