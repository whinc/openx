// The tree's Settings dialog: opened from the tree footer or the ignored-file
// notice, and each change applies and persists at once.

import { useEffect, useState } from "react";
import {
  createDialogController,
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogTitle,
} from "@ui-sdk/react/dialog";
import { Field, FieldDescription, FieldLabel } from "@ui-sdk/react/field";
import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import { t } from "../i18n.ts";
import { readGitignore, TREE_GITIGNORE_EVENT, TREE_SETTINGS_EVENT, writeGitignore } from "../tree-prefs.ts";

const settings = createDialogController();
let opener: HTMLElement | null = null;

function settingsOpen(): boolean {
  return document.querySelector('[data-slot="dialog-content"][data-open]') !== null;
}

export function SettingsDialog({ initialGitignore }: { initialGitignore: boolean }) {
  const [gitignore, setGitignore] = useState(initialGitignore);

  useEffect(() => {
    setGitignore(readGitignore(initialGitignore));
    const onClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      const button = target?.closest<HTMLElement>(".tree-settings-button");
      if (!button || settingsOpen()) return;
      event.preventDefault();
      opener = button;
      void settings.open();
    };
    const onOpenEvent = () => {
      if (settingsOpen()) return;
      opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      void settings.open();
    };
    document.addEventListener("click", onClick);
    window.addEventListener(TREE_SETTINGS_EVENT, onOpenEvent);
    return () => {
      document.removeEventListener("click", onClick);
      window.removeEventListener(TREE_SETTINGS_EVENT, onOpenEvent);
    };
  }, [initialGitignore]);

  const change = (next: boolean): void => {
    setGitignore(next);
    writeGitignore(next);
    window.dispatchEvent(new CustomEvent(TREE_GITIGNORE_EVENT, { detail: next }));
  };

  return (
    <Dialog
      controller={settings}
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
      <DialogContent className="settings-dialog">
        <DialogTitle>{t("settings.title")}</DialogTitle>
        <Field className="settings-field">
          <Switch checked={gitignore} onCheckedChange={(next) => change(next === true)}>
            <SwitchThumb />
          </Switch>
          <div data-slot="stack">
            <FieldLabel>{t("settings.ignoreGitignored")}</FieldLabel>
            <FieldDescription>{t("settings.ignoreGitignoredDescription")}</FieldDescription>
          </div>
        </Field>
        <div className="info-actions">
          <DialogClose>{t("common.close")}</DialogClose>
        </div>
      </DialogContent>
    </Dialog>
  );
}
