import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  createConfirm,
} from "@ui-sdk/react/alert-dialog";
import { t } from "../i18n.ts";

export interface ConfirmAsk {
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string;
}

const confirm = createConfirm<ConfirmAsk>();

/** Ask a yes/no question and resolve true only when the confirming button was pressed. */
export function askConfirm(ask: ConfirmAsk): Promise<boolean> {
  return confirm(ask);
}

export function ConfirmHost() {
  return (
    <AlertDialog controller={confirm.controller}>
      <AlertDialogBackdrop />
      <AlertDialogContent<ConfirmAsk> className="confirm-dialog">
        {(state) => (
          <>
            <div data-slot="stack">
              <AlertDialogTitle>{state.payload?.title ?? t("common.unsure")}</AlertDialogTitle>
              <AlertDialogDescription>{state.payload?.description ?? ""}</AlertDialogDescription>
            </div>
            <div data-slot="row" className="confirm-actions">
              <AlertDialogClose>{state.payload?.cancelLabel ?? t("common.cancel")}</AlertDialogClose>
              <AlertDialogClose data-variant="solid" value="confirm">
                {state.payload?.confirmLabel ?? t("common.confirm")}
              </AlertDialogClose>
            </div>
          </>
        )}
      </AlertDialogContent>
    </AlertDialog>
  );
}
