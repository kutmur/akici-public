import * as Dialog from "@radix-ui/react-dialog";
import { useState } from "react";
import { toast } from "sonner";
import { adminJobAction } from "../../api/client";
import {
  BTN_GHOST,
  BTN_PRIMARY,
  DIALOG_CONTENT,
  DIALOG_OVERLAY,
  GHOST_STYLE,
  PRIMARY_STYLE,
} from "../../components/ui";
import { useI18n } from "../../state/prefs";

export function AdminDeleteDialog({
  slug,
  open,
  onOpenChange,
  onDeleted,
}: {
  slug: string;
  open: boolean;
  onOpenChange(o: boolean): void;
  onDeleted(): void;
}) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);

  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await adminJobAction(slug, "delete");
      toast.success(t("admin.delete.done"));
      onOpenChange(false);
      onDeleted();
    } catch {
      toast.error(t("admin.delete.failed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <Dialog.Portal>
        <Dialog.Overlay className={DIALOG_OVERLAY} />
        <Dialog.Content
          data-testid="admin-delete-dialog"
          role="alertdialog"
          className={DIALOG_CONTENT}
          style={{ color: "var(--bone)" }}
        >
          <div className="flex flex-col gap-4">
            <Dialog.Title className="text-[24px]" style={{ fontFamily: "'Instrument Serif', serif" }}>
              {t("admin.delete.title")}
            </Dialog.Title>
            <Dialog.Description className="text-[14px]" style={{ color: "var(--muted)" }}>
              {t("admin.delete.body")}
            </Dialog.Description>
            <div className="flex justify-end gap-3">
              <Dialog.Close className={BTN_GHOST} style={GHOST_STYLE} type="button" disabled={busy}>
                {t("admin.delete.cancel")}
              </Dialog.Close>
              <button
                type="button"
                data-testid="admin-delete-confirm"
                disabled={busy}
                onClick={() => void confirm()}
                className={BTN_PRIMARY}
                style={PRIMARY_STYLE}
              >
                {t("admin.delete.confirm")}
              </button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
