// The left shelf: crumbs, the tree, and the help sheet's mount point. It is a
// React island because folding it on a phone is ui-sdk's Collapsible to own.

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
}

/** A tree path as a URL: segments encoded, slashes kept. */
function linkPath(path: string): string {
  return path.split("/").filter(Boolean).map((part) => encodeURIComponent(part)).join("/");
}

export function TreeAside({ treeHtml, empty, crumbs, label, paneName, paths, query, writable = false }: TreeAsideProps) {
  const hasFile = paneName !== null;
  const back = query === null ? "?" : `?q=${encodeURIComponent(query)}`;
  // A phone folds the shelf when a file is open, and unfolds when it turns
  // sideways. The server cannot know the width, so until hydration settles it
  // the page paints a file's shelf folded; otherwise the tree flashes open and
  // collapses a frame later.
  const [open, setOpen] = useState(true);
  const [mounted, setMounted] = useState(false);
  // The client boots the tree after this commit, so it never touches nodes
  // React is still hydrating.
  useEffect(() => {
    const bridge = window as unknown as { __openxAsideReady?: boolean };
    bridge.__openxAsideReady = true;
    window.dispatchEvent(new Event("openx-aside-ready"));
  }, []);
  useEffect(() => {
    const narrow = window.matchMedia("(max-width: 900px)");
    const sync = (event: MediaQueryListEvent) => {
      if (!event.matches) setOpen(true);
      else if (hasFile) setOpen(false);
    };
    setMounted(true);
    if (narrow.matches && hasFile) setOpen(false);
    narrow.addEventListener("change", sync);
    return () => narrow.removeEventListener("change", sync);
  }, [hasFile]);
  const collapsed = !open || (hasFile && !mounted);

  return (
    <aside
      className="tree"
      aria-label={t("shelf.directoryTree")}
      data-collapsed={collapsed ? "" : undefined}
    >
      <Collapsible open={open} onOpenChange={setOpen}>
        {empty ? null : (
          <CollapsibleTrigger className="tree-handle">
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
          <p className="tree-note">
            {t("shelf.noteMove")}
            <br />
            {t("shelf.noteFilter")}
          </p>
        </CollapsiblePanel>
      </Collapsible>
      {writable ? (
        <>
          <ConfirmHost />
          <MoveHost />
        </>
      ) : null}
      <HelpSheet />
      <FileInfoDialog />
    </aside>
  );
}