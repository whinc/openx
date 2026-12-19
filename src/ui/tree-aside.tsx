// The left shelf: crumbs, the tree, and the help sheet's mount point. It is a
// React island because folding it on a phone is ui-sdk's Collapsible to own.
// In drawer mode it is the single-file page's hidden-by-default explorer.

import { useEffect, useState } from "react";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import { Toolbar, ToolbarButton } from "@ui-sdk/react/toolbar";
import { t } from "../i18n.ts";
import { ConfirmHost } from "../client/confirm.tsx";
import { FileInfoDialog } from "../client/file-info.tsx";
import { HelpSheet } from "../client/help.tsx";
import { MoveHost } from "../client/move.tsx";

export interface Crumb {
  name: string;
  href: string;
}

export interface TreeAsideProps {
  treeHtml: string;
  empty: boolean;
  crumbs: Crumb[];
  /** The folder whose tree this is, for the folded bar. */
  label: string;
  /** The open file, shown on the folded bar after the folder. */
  paneName: string | null;
  paths: string[];
  query: string | null;
  /** True only for a writable directory entry; controls render only then. */
  writable?: boolean;
  /** Single-file page drawer: starts collapsed and overlays the page. */
  drawer?: boolean;
}

/** A tree path as a URL: segments encoded, slashes kept. */
function linkPath(path: string): string {
  return path.split("/").filter(Boolean).map((part) => encodeURIComponent(part)).join("/");
}

function CloseIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
      <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" />
    </svg>
  );
}

export function TreeAside({
  treeHtml,
  empty,
  crumbs,
  label,
  paneName,
  paths,
  query,
  writable = false,
  drawer = false,
}: TreeAsideProps) {
  const hasFile = paneName !== null;
  const back = query === null ? "?" : `?q=${encodeURIComponent(query)}`;
  // A phone folds the directory page's shelf when a file is open; the drawer
  // on a single-file page starts closed everywhere and opens on demand.
  const [open, setOpen] = useState(!drawer);
  const [mounted, setMounted] = useState(false);
  // The client boots the tree after this commit, so it never touches nodes
  // React is still hydrating.
  useEffect(() => {
    const bridge = window as unknown as { __openxAsideReady?: boolean };
    bridge.__openxAsideReady = true;
    window.dispatchEvent(new Event("openx-aside-ready"));
  }, []);
  useEffect(() => {
    setMounted(true);
    const bridge = window as unknown as {
      __openxOpenTree?: boolean;
      __openxFocusFilter?: boolean;
    };
    if (drawer) {
      if (bridge.__openxOpenTree) {
        bridge.__openxOpenTree = false;
        setOpen(true);
      }
      if (bridge.__openxFocusFilter) {
        bridge.__openxFocusFilter = false;
        let tries = 0;
        const focusFilter = () => {
          // Wait until the drawer is actually open: a field inside the folded
          // panel cannot take focus, and the browser would drop it silently.
          const aside = document.querySelector("aside.tree[data-drawer]");
          const visible = aside !== null && !aside.hasAttribute("data-collapsed");
          const host = document.querySelector("file-tree-container");
          const field = host?.shadowRoot?.querySelector<HTMLInputElement>("input");
          if (visible && field !== null && field !== undefined) {
            field.focus();
            if (host?.shadowRoot?.activeElement === field) return;
          }
          if (tries++ < 40) setTimeout(focusFilter, 50);
        };
        setTimeout(focusFilter, 0);
      }
      const onSession = () => setOpen(false);
      window.addEventListener("openx-session-open", onSession);
      return () => window.removeEventListener("openx-session-open", onSession);
    }
    const narrow = window.matchMedia("(max-width: 900px)");
    const sync = (event: MediaQueryListEvent) => {
      if (!event.matches) setOpen(true);
      else if (hasFile) setOpen(false);
    };
    if (narrow.matches && hasFile) setOpen(false);
    narrow.addEventListener("change", sync);
    return () => narrow.removeEventListener("change", sync);
  }, [drawer, hasFile]);
  useEffect(() => {
    if (!drawer || !open) return;
    // Opening the tree folds the sessions sheet, even when the tree was opened
    // by the "/" shortcut before this island mounted.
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
      setOpen(false);
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [drawer, open]);
  const collapsed = drawer ? !open : !open || (hasFile && !mounted);
  const changeOpen = (next: boolean) => {
    setOpen(next);
    if (next && drawer) {
      const sessions = document.querySelector<HTMLDetailsElement>("details.sessions-drawer");
      if (sessions !== null) sessions.open = false;
    }
  };

  return (
    <>
      {drawer && open ? <div className="file-tree-backdrop" onClick={() => setOpen(false)} /> : null}
      <aside
        className="tree"
        aria-label={t("shelf.directoryTree")}
        data-drawer={drawer ? "" : undefined}
        data-collapsed={collapsed ? "" : undefined}
      >
        <Collapsible open={open} onOpenChange={changeOpen}>
          {empty ? null : (
            <CollapsibleTrigger
              className="tree-handle"
              aria-label={drawer ? t("tree.browseFiles") : undefined}
              title={drawer ? t("tree.browseFiles") : undefined}
            >
              <span className="handle-icon" aria-hidden="true">
                ☰
              </span>
              <span className="handle-label">
                {label}
                {hasFile ? ` / ${paneName}` : ""}
              </span>
              <span className="handle-hint">{collapsed ? t("shelf.browse") : t("shelf.hide")}</span>
            </CollapsibleTrigger>
          )}
          <CollapsiblePanel className="tree-panel" id="tree-panel" keepMounted>
            {drawer ? (
              <div className="file-tree-head">
                <div className="file-tree-titles">
                  <span className="file-tree-kicker">{t("tree.currentFolder")}</span>
                  <strong className="file-tree-title">{label}</strong>
                </div>
                <button
                  type="button"
                  className="file-tree-close"
                  aria-label={t("shelf.hideTree")}
                  onClick={() => setOpen(false)}
                >
                  <CloseIcon />
                </button>
              </div>
            ) : (
              <nav className="crumbs" aria-label={t("shelf.breadcrumb")}>
                <span className="prompt" aria-hidden="true">
                  ❯{" "}
                </span>
                {crumbs.map((crumb, index) => (
                  <span key={crumb.href}>
                    {index === crumbs.length - 1 ? (
                      hasFile ? (
                        <a className="here" href={back} title={t("shelf.backToFolder")}>
                          {crumb.name}
                        </a>
                      ) : (
                        <span className="here">{crumb.name}</span>
                      )
                    ) : (
                      <a href={crumb.href}>{crumb.name}</a>
                    )}
                    {index === crumbs.length - 1 ? "" : " / "}
                  </span>
                ))}
                {/* The shelf's other half: on a phone the crumbs row is the header
                    while the tree is open, and this is how it folds again. */}
                <button type="button" className="help" aria-haspopup="dialog" aria-label={t("shelf.keysAndLinks")}>
                  ?
                </button>
                {empty ? null : (
                  <button
                    type="button"
                    className="fold"
                    aria-controls="tree-panel"
                    aria-expanded={open}
                    aria-label={t("shelf.hideTree")}
                    onClick={() => setOpen(false)}
                  >
                    {t("shelf.hide")}
                  </button>
                )}
              </nav>
            )}
            {!drawer && writable ? (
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
            {/* the client reads this markup back from the DOM, whose serializer
                normalizes attributes the server wrote as-is */}
            {empty ? null : <div className="tree-host" suppressHydrationWarning dangerouslySetInnerHTML={{ __html: treeHtml }} />}
            {/* Without a script the tree cannot expand, so the same level is a list
                of plain links: a folder becomes its own page, a file its own pane. */}
            <noscript>
              <div className="tree-fallback">
                <p>{t("shelf.noscript")}</p>
                <ul>
                  {paths.map((path) => (
                    <li key={path}>
                      <a href={path.endsWith("/") ? `${linkPath(path)}/` : `?file=${linkPath(path)}`}>{path}</a>
                    </li>
                  ))}
                </ul>
              </div>
            </noscript>
            <p className="tree-note">{drawer ? t("tree.drawerNote") : (
              <>
                {t("shelf.noteMove")}
                <br />
                {t("shelf.noteFilter")}
              </>
            )}</p>
          </CollapsiblePanel>
        </Collapsible>
        {writable && !drawer ? (
          <>
            <ConfirmHost />
            <MoveHost />
          </>
        ) : null}
        {drawer ? null : <HelpSheet />}
        {drawer ? null : <FileInfoDialog />}
      </aside>
    </>
  );
}
