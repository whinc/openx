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
import {
  readGitignore,
  readHidden,
  TREE_GITIGNORE_EVENT,
  TREE_HIDDEN_EVENT,
  TREE_SETTINGS_EVENT,
  writeGitignore,
  writeHidden,
} from "../tree-prefs.ts";

const settings = createDialogController();
let opener: HTMLElement | null = null;

function settingsOpen(): boolean {
  return document.querySelector('[data-slot="dialog-content"][data-open]') !== null;
}

export function SettingsDialog({
  initialGitignore,
  initialHideHidden,
}: {
  initialGitignore: boolean;
  initialHideHidden: boolean;
}) {
  const [gitignore, setGitignore] = useState(initialGitignore);
  const [hideHidden, setHideHidden] = useState(initialHideHidden);

  useEffect(() => {
    setGitignore(readGitignore(initialGitignore));
    setHideHidden(readHidden(initialHideHidden));
    const onClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      const button = target?.closest<HTMLElement>(".tree-settings-button, .pane-settings-link");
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
  }, [initialGitignore, initialHideHidden]);

  const changeGitignore = (next: boolean): void => {
    setGitignore(next);
    writeGitignore(next);
    window.dispatchEvent(new CustomEvent(TREE_GITIGNORE_EVENT, { detail: next }));
  };

  const changeHidden = (next: boolean): void => {
    setHideHidden(next);
    writeHidden(next);
    window.dispatchEvent(new CustomEvent(TREE_HIDDEN_EVENT, { detail: next }));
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
          <Switch checked={gitignore} onCheckedChange={(next) => changeGitignore(next === true)}>
            <SwitchThumb />
          </Switch>
          <div data-slot="stack">
            <FieldLabel>{t("settings.ignoreGitignored")}</FieldLabel>
            <FieldDescription>{t("settings.ignoreGitignoredDescription")}</FieldDescription>
          </div>
        </Field>
        <Field className="settings-field">
          <Switch checked={hideHidden} onCheckedChange={(next) => changeHidden(next === true)}>
            <SwitchThumb />
          </Switch>
          <div data-slot="stack">
            <FieldLabel>{t("settings.hideHidden")}</FieldLabel>
            <FieldDescription>{t("settings.hideHiddenDescription")}</FieldDescription>
          </div>
        </Field>
        <div className="info-actions">
          <DialogClose>{t("common.close")}</DialogClose>
        </div>
      </DialogContent>
    </Dialog>
  );
}
