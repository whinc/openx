// The directory page: a React tree on the left, the selected file on the right.
// Rendered to HTML on the server; the client bundle only hydrates the tree.

import { readdirSync } from "node:fs";
import { preloadFileTree, serializeFileTreeSsrPayload } from "@pierre/trees/ssr";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { generatedPage, streamScript } from "../page.ts";
import type { PaneView } from "../pane.ts";
import { treeListing } from "../tree.ts";
import { treeSurface } from "../tree-options.ts";

export interface Crumb {
  name: string;
  href: string;
}

export interface PageNotice {
  /** What the stale `?file=` value was, in a sentence. */
  text: string;
}

export interface DirectoryPageInput {
  /** The entry id the tree and the stream are addressed by. */
  id: string;
  /** The absolute directory the page shows. */
  dir: string;
  /** The page's directory relative to the entry root, percent-encoded, no leading slash. */
  rel: string;
  /** The chosen file, relative to `dir`, or null for the first paint. */
  selected?: string | null;
  pane?: PaneView | null;
  /** Set when `?file=` named something this page cannot show. */
  notice?: PageNotice | null;
  crumbs?: Crumb[];
  nonce?: string;
}

/** The options both the server preload and the client hydration must share. */
export function treeOptions(paths: string[], unloaded: string[], expanded: string[], selected: string | null) {
  return {
    id: "openx-tree",
    paths,
    unloadedDirectories: unloaded,
    initialExpandedPaths: expanded,
    initialSelectedPaths: selected === null ? [] : [selected],
  };
}

/**
 * Copy the address the reader is on. The chosen file is part of this page's
 * URL, so the address bar already is the file's link; the button only makes
 * that fact visible.
 */
function copyScript(): string {
  return `addEventListener("DOMContentLoaded", function () {
  var button = document.querySelector(".pane-head button.copy");
  if (!button) return;
  var done = function () {
    button.textContent = "Copied";
    setTimeout(function () { button.textContent = "Copy link"; }, 1500);
  };
  button.addEventListener("click", function () {
    if (navigator.clipboard) {
      navigator.clipboard.writeText(location.href).then(done, legacy);
      return;
    }
    legacy();
  });
  // Browsers without the async clipboard, or a denied permission, get the
  // old selection trick rather than a button that silently does nothing.
  function legacy() {
    var field = document.createElement("textarea");
    field.value = location.href;
    field.setAttribute("readonly", "");
    field.style.position = "fixed";
    field.style.opacity = "0";
    document.body.appendChild(field);
    field.select();
    try {
      if (document.execCommand("copy")) done();
    } finally {
      document.body.removeChild(field);
    }
  }
});`;
}

function Pane({
  pane,
  empty,
  notice,
  count,
}: {
  pane: PaneView | null;
  empty: boolean;
  notice: PageNotice | null;
  count: number;
}): ReactElement {
  if (notice !== null) {
    return (
      <div className="pane-notice" role="status">
        <h1 className="pane-notice-title">That file is not here</h1>
        <p>{notice.text}</p>
        <p className="hint">
          The folder tree still works. <a href="?">Show this directory without a file</a>
        </p>
      </div>
    );
  }
  if (pane === null) {
    return (
      <div className="pane-empty">
        <h1>{empty ? "This directory is empty" : "No file open"}</h1>
        <p>{empty ? "Nothing here yet." : "Choose a file in the tree and it opens here."}</p>
        <p className="hint">
          {empty
            ? "Anything you add appears here on the next refresh."
            : `${count} ${count === 1 ? "item" : "items"} · folders open in place, and the file you choose becomes part of this page's address.`}
        </p>
      </div>
    );
  }
  const body =
    pane.kind === "html" ? (
      <div dangerouslySetInnerHTML={{ __html: pane.content }} />
    ) : pane.kind === "image" ? (
      <figure className="pane-image">
        <img src={pane.content} alt={pane.name} />
      </figure>
    ) : pane.kind === "video" ? (
      <video controls src={pane.content} />
    ) : pane.kind === "audio" ? (
      <audio controls src={pane.content} />
    ) : pane.kind === "frame" ? (
      <iframe className="pane-frame" src={pane.content} title={pane.name} />
    ) : (
      <p className="note">{pane.content}</p>
    );
  return (
    <>
      <header className="pane-head">
        {/* A rendered document brings its own h1; the other panes need one. */}
        {pane.heading === true ? (
          <div className="pane-title" id="pane-title" title={pane.path}>
            {pane.path}
          </div>
        ) : (
          <h1 className="pane-title" id="pane-title" title={pane.path}>
            {pane.path}
          </h1>
        )}
        <span className="pane-tools">
          <button type="button" className="copy">
            Copy link
          </button>
          <a href={pane.url}>Open on its own</a>
        </span>
      </header>
      {body}
    </>
  );
}

interface PageProps {
  treeHtml: string;
  empty: boolean;
  crumbs: Crumb[];
  pane: PaneView | null;
  notice: PageNotice | null;
  /** The current level, for a reader whose browser runs no script. */
  paths: string[];
}

/** A tree path as a URL: segments encoded, slashes kept. */
function linkPath(path: string): string {
  return path.split("/").filter(Boolean).map((part) => encodeURIComponent(part)).join("/");
}

function Page({ treeHtml, empty, crumbs, pane, notice, paths }: PageProps): ReactElement {
  return (
    <div className="split">
      <aside className="tree" aria-label="Directory tree">
        <nav className="crumbs" aria-label="Breadcrumb">
          <span className="prompt" aria-hidden="true">
            ❯{" "}
          </span>
          {crumbs.map((crumb, index) => (
            <span key={crumb.href}>
              {index === crumbs.length - 1 ? (
                <span className="here">{crumb.name}</span>
              ) : (
                <a href={crumb.href}>{crumb.name}</a>
              )}
              {index === crumbs.length - 1 ? "" : " / "}
            </span>
          ))}
        </nav>
        {empty ? null : <div className="tree-host" dangerouslySetInnerHTML={{ __html: treeHtml }} />}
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
                  <a href={path.endsWith("/") ? `${linkPath(path)}/` : `?file=${linkPath(path)}`}>
                    {path}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        </noscript>
        <p className="tree-note">
          ↑↓ move · ↵ opens · ⌘-click for a tab
          <br />
          local link · ends with the daemon
        </p>
      </aside>
      <section
        className={`pane${pane?.kind === "frame" ? " frame" : ""}`}
        aria-labelledby={pane === null ? undefined : "pane-title"}
        aria-label={notice === null ? undefined : "File not available"}
      >
        <Pane pane={pane} empty={empty} notice={notice} count={paths.length} />
      </section>
    </div>
  );
}

/** A JSON blob inside the page's script slot: `<` never closes the tag early. */
function scriptSafe(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

/** Chinese has no word spaces; a page of it spoken as English is unreadable. */
function hasCjk(text: string): boolean {
  return /[\u3400-\u9fff]/.test(text);
}

/**
 * The page, or null when the directory cannot be read — the caller answers that
 * as a 404, the way an unreadable index always has.
 */
export function directoryPage({
  id,
  dir,
  rel,
  selected = null,
  pane = null,
  notice = null,
  crumbs = [],
  nonce,
}: DirectoryPageInput): string | null {
  try {
    readdirSync(dir);
  } catch {
    return null;
  }
  const listing = treeListing(dir, selected);
  const options = treeOptions(listing.paths, listing.unloaded, listing.expanded, selected);
  const treeHtml =
    listing.paths.length === 0
      ? ""
      : serializeFileTreeSsrPayload(preloadFileTree({ ...options, ...treeSurface() }));
  const data = { ...options, entry: id, dir: rel, selected };
  const script =
    `window.__openxTree=${scriptSafe(data)};\n` +
    (pane?.script ?? "") +
    "\n" +
    copyScript() +
    "\n" +
    streamScript({ id, path: rel, index: true });
  const body = renderToStaticMarkup(
    <Page
      treeHtml={treeHtml}
      empty={listing.paths.length === 0}
      crumbs={crumbs}
      pane={pane}
      notice={notice}
      paths={listing.paths}
    />,
  );
  return generatedPage({
    // The tab names the file too: two open pages of one directory are common.
    title: pane === null ? dir : `${dir}/${pane.path}`,
    lang: pane !== null && hasCjk(pane.content) ? "zh-CN" : "en",
    body,
    nonce,
    script,
    assets: ["directory.js", ...(pane?.assets ?? [])],
    bodyClass: "split",
  });
}
