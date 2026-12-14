// The help sheet: one dialog, opened by any .help button or by "?" on the
// keyboard. ui-sdk owns the modal, the focus trap, Escape and returning focus.

import { useEffect } from "react";
import {
  createDialogController,
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogTitle,
} from "@ui-sdk/react/dialog";

const help = createDialogController();

// Opened from code there is no DialogTrigger for ui-sdk to hand focus back to,
// so the control that asked for the sheet is remembered here.
let opener: HTMLElement | null = null;

function sheetIsOpen(): boolean {
  return document.querySelector('[data-slot="dialog-content"][data-open]') !== null;
}

export function HelpSheet() {
  // Delegated, so the header's own button (painted outside this island) and
  // the shelf's button open the same dialog.
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      const button = target?.closest<HTMLElement>(".help");
      if (!button || sheetIsOpen()) return;
      event.preventDefault();
      opener = button;
      void help.open();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "?" || event.metaKey || event.ctrlKey || event.altKey) return;
      const typing = event.composedPath().some((node) => {
        const element = node as HTMLElement;
        return element?.tagName === "INPUT" || element?.tagName === "TEXTAREA" || element?.isContentEditable === true;
      });
      if (typing || sheetIsOpen()) return;
      event.preventDefault();
      opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      void help.open();
    };
    document.addEventListener("click", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("click", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, []);

  return (
    <Dialog
      controller={help}
      onOpenChange={(open) => {
        // After ui-sdk has put focus back to whatever held it when the sheet
        // opened from code, the control that asked for it gets focus again.
        if (open || opener === null) return;
        const target = opener;
        opener = null;
        setTimeout(() => {
          // A hidden control cannot take focus; leaving it to ui-sdk's own
          // return target beats dropping focus on the body.
          if (target.isConnected && target.offsetParent !== null) target.focus();
        }, 0);
      }}
    >
      <DialogBackdrop />
      <DialogContent className="help-sheet" aria-describedby="tree-help-lead">
        <DialogTitle id="tree-help-title">
          <span className="keys-only">Keys and links</span>
          <span className="touch-only">Rows and links</span>
        </DialogTitle>
        <dl className="keys-only">
          <dt>↑ ↓</dt>
          <dd>move through the tree</dd>
          <dt>↵</dt>
          <dd>open the row; a folder opens in place</dd>
          <dt>/</dt>
          <dd>filter the tree</dd>
          <dt>Esc</dt>
          <dd>clear the filter</dd>
          <dt>?</dt>
          <dd>open this sheet</dd>
          <dt>⌘/Ctrl-click</dt>
          <dd>open a file in a new tab</dd>
        </dl>
        <p className="touch-only">
          Tap a row to open it; a folder opens in place, and the filter above the tree narrows the list.
        </p>
        <p id="tree-help-lead">
          The address is the file: it carries the file and the filter. Copy link hands that address to someone — the
          link carries this daemon's key, so whoever holds it can read what you have open until openx stops.
        </p>
        <p>Open without the tree reads the file in a tab of its own, with no shelf beside it.</p>
        <div className="help-actions">
          <DialogClose>Close</DialogClose>
        </div>
      </DialogContent>
    </Dialog>
  );
}
