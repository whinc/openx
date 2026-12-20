// The unified browser page's tree drawer: directory entries open pinned, file
// entries start folded, and the user's own choice is remembered for the tab in
// sessionStorage.

import { useEffect, useState } from "react";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import { Toolbar, ToolbarButton } from "@ui-sdk/react/toolbar";
import { t } from "../i18n.ts";
import { ConfirmHost } from "../client/confirm.tsx";
import { FileInfoDialog } from "../client/file-info.tsx";
import { HelpSheet } from "../client/help.tsx";
import { MoveHost } from "../client/move.tsx";
import { SettingsDialog } from "../client/settings.tsx";
import type { EntryKind } from "../shared.ts";

export interface TreeAsideProps {
  treeHtml: string;
  empty: boolean;
  /** The entry root's folder name, for the drawer header. */
  label: string;
  /** The open file, for the folded handle's accessible context. */
  paneName: string | null;
  paths: string[];
  /** True only for a writable directory entry; controls render only then. */
  writable?: boolean;
  entryKind?: EntryKind;
  gitignore?: boolean;
}

const TREE_VIEW_KEY = "openx-tree-view";
const NARROW_QUERY = "(max-width: 900px)";

interface TreeViewState {
  open: boolean;
  pinned: boolean;
}

function readTreeView(): TreeViewState | null {
  try {
    const raw = sessionStorage.getItem(TREE_VIEW_KEY);
    if (raw === null) return null;
    const value: unknown = JSON.parse(raw);
    if (value === null || typeof value !== "object") return null;
    const record = value as Record<string, unknown>;
    return { open: record.open === true, pinned: record.pinned === true };
  } catch {
    return null;
  }
}

function rememberTreeView(state: TreeViewState): void {
  try {
    sessionStorage.setItem(TREE_VIEW_KEY, JSON.stringify(state));
  } catch {
    // storage may be full or disabled; the state simply lives for this page
  }
}

function CloseIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
      <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" />
    </svg>
  );
}

function PinIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M9.5 2.2 13.8 6.5l-2.1.7-2.6 2.6.2 2.7-2-2-3.7 3.7" />
      <path d="M9.5 2.2 6.7 5l4.3 4.3 2.8-2.8" />
    </svg>
  );
}

function GearIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="8" cy="8" r="2.2" />
      <path d="M8 1.8v1.5M8 12.7v1.5M1.8 8h1.5M12.7 8h1.5M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M12.4 3.6l-1.1 1.1M4.7 11.3l-1.1 1.1" />
    </svg>
  );
}

/** A tree path as a URL: segments encoded, slashes kept. */
function linkPath(path: string): string {
  return path.split("/").filter(Boolean).map((part) => encodeURIComponent(part)).join("/");
}

export function TreeAside({
  treeHtml,
  empty,
  label,
  paneName,
  paths,
  writable = false,
  entryKind = "file",
  gitignore = true,
}: TreeAsideProps) {
  const defaultPinned = entryKind === "dir";
  const [view, setView] = useState<TreeViewState>({ open: defaultPinned, pinned: defaultPinned });
  const [narrow, setNarrow] = useState(false);
  const [restored, setRestored] = useState(false);
  const open = view.open;
  const pinned = view.pinned && !narrow;
  const updateView = (updater: (current: TreeViewState) => TreeViewState): void => {
    setView((current) => {
      const next = updater(current);
      rememberTreeView(next);
      return next;
    });
  };

  // Restore this tab's drawer state before the tree boots, and follow the one
  // breakpoint that turns a pinned column back into an overlay.
  useEffect(() => {
    const stored = readTreeView();
    const media = window.matchMedia(NARROW_QUERY);
    setNarrow(media.matches);
    if (stored !== null) setView(stored);
    else if (media.matches && defaultPinned) setView({ open: false, pinned: defaultPinned });
    const sync = () => setNarrow(media.matches);
    media.addEventListener("change", sync);
    setRestored(true);
    return () => media.removeEventListener("change", sync);
  }, [defaultPinned]);
  useEffect(() => {
    if (!restored) return;
    document.body.classList.toggle("tree-pinned", pinned && open);
  }, [restored, pinned, open]);
  useEffect(() => {
    if (!restored) return;
    const bridge = window as unknown as { __openxAsideReady?: boolean };
    bridge.__openxAsideReady = true;
    window.dispatchEvent(new Event("openx-aside-ready"));
  }, [restored]);
  useEffect(() => {
    const onSession = () => {
      // Another sheet opening folds the tree without counting as a pin choice.
      if (!pinned) setView((current) => (current.open ? { ...current, open: false } : current));
    };
    window.addEventListener("openx-session-open", onSession);
    return () => window.removeEventListener("openx-session-open", onSession);
  }, [pinned]);
  useEffect(() => {
    if (!open) return;
    // Opening the tree folds the sessions sheet.
    const sessions = document.querySelector<HTMLDetailsElement>("details.sessions-drawer");
    if (sessions !== null) sessions.open = false;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const path = event.composedPath();
      const inDialog = path.some((node) => {
        const element = node as HTMLElement;
        const slot = element?.getAttribute?.("data-slot");
        return slot === "dialog-content" || slot === "alert-dialog-content";
      });
      if (inDialog) return;
      const host = document.querySelector("file-tree-container");
      const field = host?.shadowRoot?.querySelector<HTMLInputElement>("input");
      if (field !== null && field !== undefined && field.value !== "") return;
      const inField = path.some((node) => {
        const element = node as HTMLElement;
        return element?.tagName === "INPUT" || element?.tagName === "TEXTAREA" || element?.isContentEditable === true;
      });
      if (inField && field !== null && field !== undefined && field.value !== "") return;
      event.preventDefault();
      event.stopPropagation();
      updateView((current) => ({ ...current, open: false }));
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [open]);

  const changeOpen = (next: boolean) => {
    updateView((current) => ({ ...current, open: next }));
    if (next) {
      const sessions = document.querySelector<HTMLDetailsElement>("details.sessions-drawer");
      if (sessions !== null) sessions.open = false;
    }
  };
  const togglePin = () => {
    updateView((current) => ({ open: true, pinned: !current.pinned }));
  };
  const close = () => updateView((current) => ({ ...current, open: false }));
  const collapsed = !open;

  return (
    <>
      {open && !pinned ? <div className="file-tree-backdrop" onClick={close} /> : null}
      <aside
        className="tree"
        aria-label={t("shelf.directoryTree")}
        data-drawer=""
        data-collapsed={collapsed ? "" : undefined}
        data-pinned={pinned ? "" : undefined}
      >
        <Collapsible open={open} onOpenChange={changeOpen}>
          <CollapsibleTrigger
            className="tree-handle"
            aria-label={t("tree.browseFiles")}
            title={t("tree.browseFiles")}
          >
            <span className="handle-icon" aria-hidden="true">
              ☰
            </span>
            <span className="handle-label">
              {label}
              {paneName !== null ? ` / ${paneName}` : ""}
            </span>
            <span className="handle-hint">{collapsed ? t("shelf.browse") : t("shelf.hide")}</span>
          </CollapsibleTrigger>
          <CollapsiblePanel className="tree-panel" id="tree-panel" keepMounted>
            <div className="file-tree-head">
              <div className="file-tree-titles">
                <span className="file-tree-kicker">{t("tree.currentFolder")}</span>
                <strong className="file-tree-title">{label}</strong>
              </div>
              <button
                type="button"
                className="file-tree-pin"
                aria-label={t(pinned ? "tree.unpin" : "tree.pin")}
                aria-pressed={pinned}
                title={t(pinned ? "tree.unpin" : "tree.pin")}
                onClick={togglePin}
              >
                <PinIcon />
              </button>
              <button
                type="button"
                className="file-tree-close"
                aria-label={t("shelf.hideTree")}
                onClick={close}
              >
                <CloseIcon />
              </button>
            </div>
            {writable ? (
              <>
                <Toolbar className="tree-actions" aria-label={t("shelf.create")}>
                  <ToolbarButton type="button" data-action="new-file">
                    {t("shelf.newFile")}
                  </ToolbarButton>
                  <ToolbarButton type="button" data-action="new-folder">
                    {t("shelf.newFolder")}
                  </ToolbarButton>
                </Toolbar>
                <p className="tree-write-status" role="status" aria-live="polite" hidden />
              </>
            ) : null}
            {empty ? (
              <p className="tree-empty">{t("pane.emptyFolder")}</p>
            ) : (
              <div className="tree-host" suppressHydrationWarning dangerouslySetInnerHTML={{ __html: treeHtml }} />
            )}
            <noscript>
              <div className="tree-fallback">
                <p>{t("shelf.noscript")}</p>
                <ul>
                  {paths.map((path) => (
                    <li key={path}>
                      <a href={path.endsWith("/") ? `${linkPath(path)}/` : `${linkPath(path)}`}>{path}</a>
                    </li>
                  ))}
                </ul>
              </div>
            </noscript>
            <p className="tree-note">{t("tree.drawerNote")}</p>
            <div className="tree-settings">
              <button type="button" className="tree-settings-button">
                <GearIcon />
                {t("settings.entry")}
              </button>
            </div>
          </CollapsiblePanel>
        </Collapsible>
      </aside>
      {writable ? (
        <>
          <ConfirmHost />
          <MoveHost />
        </>
      ) : null}
      <HelpSheet />
      <FileInfoDialog />
      <SettingsDialog initialGitignore={gitignore} />
    </>
  );
}
