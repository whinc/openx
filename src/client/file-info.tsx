// The file info dialog: the path row's View info action opens it with the
// open file's name, type/size and both path forms. ui-sdk owns focus, Escape
// and the backdrop; the DOM is read on click so a pane refreshed in place
// (rename, move, edit save) shows the current file.

import { useEffect } from "react";
import {
  createDialogController,
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogTitle,
} from "@ui-sdk/react/dialog";
import { t } from "../i18n.ts";

export interface FileInfo {
  name: string;
  meta: string;
  relative: string;
  absolute: string;
}

const info = createDialogController<FileInfo>();
let opener: HTMLElement | null = null;

export function FileInfoDialog() {
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      const button = target?.closest<HTMLElement>(".pane-path-info");
      if (!button) return;
      const row = button.closest(".pane-path");
      opener = button;
      void info.open({
        payload: {
          name:
            row?.getAttribute("data-info-name") ||
            document.querySelector<HTMLElement>(".pane-title")?.textContent ||
            "",
          meta:
            row?.getAttribute("data-info-meta") ??
            document.querySelector<HTMLElement>(".pane-meta")?.textContent ??
            "",
          relative: row?.getAttribute("data-relative") ?? "",
          absolute: row?.getAttribute("data-absolute") ?? "",
        },
      });
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);

  return (
    <Dialog
      controller={info}
      onOpenChange={(open) => {
        if (open || opener === null) return;
        const target = opener;
        opener = null;
        setTimeout(() => {
          if (target.isConnected && target.offsetParent !== null) target.focus();
        }, 0);
      }}
    >
      <DialogBackdrop />
      <DialogContent<FileInfo> className="info-dialog">
        {(state) => {
          const file = state.payload;
          return (
            <>
              <DialogTitle>{file?.name || t("info.title")}</DialogTitle>
              <dl className="file-info">
                {file?.meta ? (
                  <>
                    <dt>{t("info.typeSize")}</dt>
                    <dd>{file.meta}</dd>
                  </>
                ) : null}
                <dt>{t("info.path")}</dt>
                <dd>{file?.relative ?? ""}</dd>
                <dt>{t("info.absolutePath")}</dt>
                <dd>{file?.absolute ?? ""}</dd>
              </dl>
              <div className="info-actions">
                <DialogClose>{t("common.close")}</DialogClose>
              </div>
            </>
          );
        }}
      </DialogContent>
    </Dialog>
  );
}
