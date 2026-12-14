// The left shelf: crumbs, the tree, and the help sheet's mount point. It is a
// React island because folding it on a phone is ui-sdk's Collapsible to own.

import { useEffect, useState } from "react";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";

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
}

/** A tree path as a URL: segments encoded, slashes kept. */
function linkPath(path: string): string {
  return path.split("/").filter(Boolean).map((part) => encodeURIComponent(part)).join("/");
}

export function TreeAside({ treeHtml, empty, crumbs, label, paneName, paths, query }: TreeAsideProps) {
  const hasFile = paneName !== null;
  const back = query === null ? "?" : `?q=${encodeURIComponent(query)}`;
  // A phone folds the shelf when a file is open, and unfolds when it turns
  // sideways; the server paints it open, then this settles it.
  const [open, setOpen] = useState(true);
  useEffect(() => {
    const narrow = window.matchMedia("(max-width: 900px)");
    const sync = (event: MediaQueryListEvent) => {
      if (!event.matches) setOpen(true);
      else if (hasFile) setOpen(false);
    };
    if (narrow.matches && hasFile) setOpen(false);
    narrow.addEventListener("change", sync);
    return () => narrow.removeEventListener("change", sync);
  }, [hasFile]);

  return (
    <aside
      className="tree"
      aria-label="Directory tree"
      data-file={hasFile ? "" : undefined}
      data-collapsed={open ? undefined : ""}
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
            <span className="handle-hint">{open ? "Hide" : "Browse"}</span>
          </CollapsibleTrigger>
        )}
        <CollapsiblePanel className="tree-panel" id="tree-panel" keepMounted>
          <nav className="crumbs" aria-label="Breadcrumb">
            <span className="prompt" aria-hidden="true">
              ❯{" "}
            </span>
            {crumbs.map((crumb, index) => (
              <span key={crumb.href}>
                {index === crumbs.length - 1 ? (
                  hasFile ? (
                    <a className="here" href={back} title="Back to the folder">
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
            <button type="button" className="help" aria-haspopup="dialog" aria-label="Keys and links">
              ?
            </button>
            {empty ? null : (
              <button
                type="button"
                className="fold"
                aria-controls="tree-panel"
                aria-expanded={open}
                aria-label="Hide the file tree"
                onClick={() => setOpen(false)}
              >
                Hide
              </button>
            )}
          </nav>
          {/* the client reads this markup back from the DOM, whose serializer
              normalizes attributes the server wrote as-is */}
          {empty ? null : <div className="tree-host" suppressHydrationWarning dangerouslySetInnerHTML={{ __html: treeHtml }} />}
          <p className="tree-nomatch" role="status" hidden>
            No files match.
          </p>
          {/* Without a script the tree cannot expand, so the same level is a list
              of plain links: a folder becomes its own page, a file its own pane. */}
          <noscript>
            <div className="tree-fallback">
              <p>The tree needs JavaScript. This folder, as links:</p>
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
            ↑↓ move · ↵ open
            <br />
            / filter · ? help
          </p>
        </CollapsiblePanel>
      </Collapsible>
      {/* ui-sdk's Dialog mounts here; the markup is in src/client/help.tsx. */}
      <div id="tree-help-root" />
    </aside>
  );
}
