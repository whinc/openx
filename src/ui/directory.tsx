// The directory page: a React tree on the left, the selected file on the right.
// Rendered to HTML on the server; the client bundle only hydrates the tree.

import { readdirSync, statSync } from "node:fs";
import { basename, extname, join, relative, sep } from "node:path";
import { preloadFileTree, serializeFileTreeSsrPayload } from "@pierre/trees/ssr";
import type { ReactElement } from "react";
import { renderToStaticMarkup, renderToString } from "react-dom/server";
import { hasCjk } from "../html.ts";
import type { Theme } from "../config.ts";
import { generatedPage, streamScript } from "../page.ts";
import { editabilityOf, type Editability } from "../fs-ops.ts";
import { formatBytes, type PaneView } from "../pane.ts";
import { treeListing } from "../tree.ts";
import { treeSurface } from "../tree-options.ts";
import { TreeAside, type Crumb } from "./tree-aside.tsx";

export type { Crumb };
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
  /** The filter the address carries, applied to the tree on the first paint. */
  query?: string | null;
  crumbs?: Crumb[];
  nonce?: string;
  /** The daemon's token: the copied link carries it, or a recipient sees 403. */
  token?: string;
  /** The configured page theme; auto follows the system. */
  theme?: Theme;
  /** Whether the entry is a writable directory; read-only pages render no controls. */
  writable?: boolean;
  /** The registered directory root, for resolving edit eligibility; defaults to `dir`. */
  entryRoot?: string;
}

/** The options both the server preload and the client hydration must share. */
export function treeOptions(
  paths: string[],
  unloaded: string[],
  expanded: string[],
  selected: string | null,
  query: string | null,
) {
  return {
    id: "openx-tree",
    paths,
    unloadedDirectories: unloaded,
    initialExpandedPaths: expanded,
    initialSelectedPaths: selected === null ? [] : [selected],
    // The filter lives in the address too, so opening a file keeps the list
    // the reader had narrowed it to.
    initialSearchQuery: query ?? undefined,
  };
}

/**
 * Copy the address the reader is on. The chosen file is part of this page's
 * URL, so the address bar already is the file's link; the button only makes
 * that fact visible.
 */
function copyScript(token?: string): string {
  return `addEventListener("DOMContentLoaded", function () {
  var button = document.querySelector(".pane-head button.copy");
  if (!button) return;
  // The page's own address has had its token turned into a cookie, so a link
  // handed to another browser needs the token put back.
  var token = ${JSON.stringify(token ?? "")};
  var address = function () {
    var link = new URL(location.href);
    if (token) link.searchParams.set("token", token);
    return link.toString();
  };
  var done = function () {
    button.textContent = "Copied";
    setTimeout(function () { button.textContent = "Copy link"; }, 1500);
  };
  // A refused clipboard must not look like a copy that worked.
  var failed = function () {
    button.textContent = "Copy failed \u00b7 use the address";
    setTimeout(function () { button.textContent = "Copy link"; }, 2500);
  };
  // The async clipboard is the first move: it leaves the page's selection and
  // focus alone. The selection trick is the fallback for a browser without it,
  // a denied permission, or a prompt that never answers — a button that stays
  // mute reads as broken.
  var settled = false;
  var finish = function (copied) {
    if (settled) return;
    settled = true;
    if (copied) done();
    else failed();
  };
  button.addEventListener("click", function () {
    settled = false;
    if (!navigator.clipboard) {
      finish(legacy());
      return;
    }
    navigator.clipboard.writeText(address()).then(
      function () { finish(true); },
      function () { finish(legacy()); },
    );
    setTimeout(function () { if (!settled) finish(legacy()); }, 800);
  });
  function legacy() {
    var active = document.activeElement;
    var field = document.createElement("textarea");
    field.value = address();
    field.setAttribute("readonly", "");
    field.style.position = "fixed";
    field.style.opacity = "0";
    document.body.appendChild(field);
    field.select();
    var copied = false;
    try {
      copied = document.execCommand("copy");
    } catch {
      copied = false;
    } finally {
      document.body.removeChild(field);
      // select() moves focus to the scratch field; a keyboard reader gets it
      // back where it was, or the next Tab starts from the top of the page.
      if (active && typeof active.focus === "function") active.focus();
    }
    return copied;
  }
});`;
}

/** The folders a path lives under: context above the file name, and the way back. */
function ParentPath({ path, back }: { path: string; back: string }): ReactElement | null {
  const cut = path.lastIndexOf("/");
  if (cut === -1) return null;
  return (
    <a className="pane-dir" href={back} title="Back to the folder">
      {path.slice(0, cut + 1)}
    </a>
  );
}

export interface ListingEntry {
  /** The entry's path relative to the folder: folders end in "/". */
  path: string;
  name: string;
  dir: boolean;
  type: string;
  size: string;
  modified: string;
  iso: string;
}

/** Entries shown on the opening screen before the count takes over. */
const LISTING_LIMIT = 100;

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/** The page's own level with the facts `ls -l` would print, one stat each. */
function rootListing(dir: string, paths: string[]): ListingEntry[] {
  const entries: ListingEntry[] = [];
  for (const rel of paths) {
    const bare = rel.endsWith("/") ? rel.slice(0, -1) : rel;
    if (bare.includes("/")) continue;
    const directory = rel.endsWith("/");
    let modified = "";
    let iso = "";
    let size = "—";
    try {
      const stat = statSync(join(dir, bare));
      const when = stat.mtime;
      iso = when.toISOString();
      modified = `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())} ${pad(when.getHours())}:${pad(when.getMinutes())}`;
      if (!directory) size = formatBytes(stat.size);
    } catch {
      // an entry that vanished between readdir and stat still has a row
    }
    const extension = directory ? "" : extname(bare).slice(1).toLowerCase();
    entries.push({
      path: rel,
      name: bare,
      dir: directory,
      type: directory ? "folder" : extension || "file",
      size,
      modified,
      iso,
    });
  }
  return entries;
}

function Pane({
  pane,
  empty,
  notice,
  count,
  entries,
  fileCount,
  folder,
  query,
  writable,
  edit,
}: {
  pane: PaneView | null;
  empty: boolean;
  notice: PageNotice | null;
  count: number;
  /** The page's own level, for the opening listing. */
  entries: ListingEntry[];
  /** How many files the folder holds: the offer names what it leaves out. */
  fileCount: number;
  /** The folder's name: the subject of a page with no file open. */
  folder: string;
  /** The tree's filter, so the way back to the folder keeps it. */
  query: string | null;
  writable: boolean;
  edit: Editability | null;
}): ReactElement {
  const back = query === null ? "?" : `?q=${encodeURIComponent(query)}`;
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
        {/* The folder is the subject of the page, so it is the headline; the
            state is the sentence under it. */}
        <h1>{folder}</h1>
        {/* Both states are rendered, and the filter box switches between them:
            the pane used to keep the sentence the server painted, so a live
            query left it counting files the tree no longer showed. */}
        <div className="pane-filtered" hidden={query === null || query.trim() === ""}>
          <p>
            The tree is filtered to “<span className="pane-filter-word">{query?.trim() ?? ""}</span>”.
          </p>
          <p className="hint">
            <a href="?">Clear the filter</a> to see the whole folder again.
          </p>
        </div>
        <div className="pane-listing" hidden={query !== null && query.trim() !== ""}>
          <p>{empty ? "This folder is empty." : "Choose a file in the tree and it opens here."}</p>
          <p className="hint">
            {empty
              ? "Anything you add appears here on the next refresh."
              : `${fileCount} ${fileCount === 1 ? "file" : "files"} · ${count - fileCount} ${
                  count - fileCount === 1 ? "folder" : "folders"
                }`}
          </p>
          {entries.length === 0 ? null : (
            <>
              <table className="listing">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Type</th>
                    <th className="size">Size</th>
                    <th>Modified</th>
                  </tr>
                </thead>
                <tbody>
                  {entries.slice(0, LISTING_LIMIT).map((entry) => (
                    <tr key={entry.path}>
                      <td className="name">
                        {entry.dir ? (
                          <span className="folder">{entry.name}/</span>
                        ) : (
                          <a href={`?file=${linkPath(entry.path)}`}>{entry.name}</a>
                        )}
                      </td>
                      <td className="type">{entry.type}</td>
                      <td className="size">{entry.size}</td>
                      <td className="modified">
                        {entry.iso === "" ? "—" : <time dateTime={entry.iso}>{entry.modified}</time>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {entries.length > LISTING_LIMIT ? (
                <p className="hint">Showing {LISTING_LIMIT} of {entries.length} entries</p>
              ) : null}
            </>
          )}
        </div>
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
      <figure className="pane-media">
        <video controls src={pane.content} />
      </figure>
    ) : pane.kind === "audio" ? (
      <figure className="pane-media pane-audio">
        <audio controls src={pane.content} />
      </figure>
    ) : pane.kind === "frame" ? (
      <iframe className="pane-frame" src={pane.content} title={pane.name} />
    ) : (
      <p className="note">{pane.content}</p>
    );
  return (
    <>
      <header className="pane-head">
        <div className="pane-file">
          <ParentPath path={pane.path} back={back} />
          <div className="pane-heading">
            <h1 className="pane-title" id="pane-title" title={pane.path}>
              {pane.name}
            </h1>
            <span className="pane-meta">{pane.meta}</span>
          </div>
        </div>
        <span className="pane-tools">
          {writable && edit?.editable === true ? (
            <button type="button" className="edit">
              Edit
            </button>
          ) : null}
          <button type="button" className="copy" aria-live="polite">
            Copy link
          </button>
          <a href={pane.url} target="_blank" rel="noopener">
            Open without the tree
          </a>
          {/* the shelf's help button folds away with the shelf, so the header
              carries a second one for the narrow layout; it trails the two
              actions rather than leading them with a bare question mark */}
          <button
            type="button"
            className="help help-inline"
            aria-haspopup="dialog"
            aria-label="Keys and links"
          >
            ?
          </button>
        </span>
      </header>
      {writable && edit !== null && !edit.editable ? (
        <p className="pane-edit-note" role="note">
          {edit.message ?? "This file cannot be edited."}
        </p>
      ) : null}
      {body}
    </>
  );
}

interface PageProps {
  asideHtml: string;
  empty: boolean;
  crumbs: Crumb[];
  pane: PaneView | null;
  notice: PageNotice | null;
  /** The current level, for a reader whose browser runs no script. */
  paths: string[];
  /** The page's own level with size and mtime, for the opening listing. */
  entries: ListingEntry[];
  /** The filter the address carries, kept by the links back to the folder. */
  query?: string | null;
  writable: boolean;
  edit: Editability | null;
}

/** A tree path as a URL: segments encoded, slashes kept. */
function linkPath(path: string): string {
  return path.split("/").filter(Boolean).map((part) => encodeURIComponent(part)).join("/");
}

/** The shelf's handle names the folder whose tree it holds. */
function handleLabel(crumbs: Crumb[]): string {
  return crumbs.length === 0 ? "Files" : crumbs[crumbs.length - 1]!.name;
}

function Page({ asideHtml, empty, crumbs, pane, notice, paths, entries, query = null, writable, edit }: PageProps): ReactElement {
  // Counts describe the folder even when the opening listing is hidden.
  const files = paths.filter((path) => !path.endsWith("/"));
  // The folder the reader is in, as a link: with a file open it is the way back
  // to the listing, and it keeps whatever filter they had.
  const back = query === null ? "?" : `?q=${encodeURIComponent(query)}`;
  return (
    <div className="split">
      <div id="tree-aside-root" dangerouslySetInnerHTML={{ __html: asideHtml }} />
      <section
        className={`pane${pane?.kind === "frame" ? " frame" : ""}`}
        aria-labelledby={pane === null ? undefined : "pane-title"}
        aria-label={notice === null ? undefined : "File not available"}
      >
        <Pane
          pane={pane}
          empty={empty}
          notice={notice}
          count={paths.length}
          entries={pane === null && notice === null ? entries : []}
          fileCount={files.length}
          folder={handleLabel(crumbs)}
          query={query}
          writable={writable}
          edit={edit}
        />
      </section>
    </div>
  );
}

/** A JSON blob inside the page's script slot: `<` never closes the tag early. */
function scriptSafe(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c");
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
  query = null,
  nonce,
  token,
  theme,
  writable = false,
  entryRoot,
}: DirectoryPageInput): string | null {
  try {
    readdirSync(dir);
  } catch {
    return null;
  }
  const listing = treeListing(dir, selected);
  const editRoot = entryRoot ?? dir;
  const editablePaths: string[] = [];
  const editInfo = new Map<string, Editability>();
  if (writable) {
    for (const path of listing.paths) {
      if (path.endsWith("/")) continue;
      let rel: string;
      try {
        rel = relative(editRoot, join(dir, path)).split(sep).join("/");
      } catch {
        continue;
      }
      const info = editabilityOf(editRoot, rel);
      editInfo.set(path, info);
      if (info.editable) editablePaths.push(path);
    }
  }
  const selectedEdit =
    writable && pane !== null
      ? (editInfo.get(pane.path) ??
        editabilityOf(editRoot, relative(editRoot, join(dir, pane.path)).split(sep).join("/")))
      : null;
  const options = treeOptions(listing.paths, listing.unloaded, listing.expanded, selected, query);
  const treeHtml =
    listing.paths.length === 0
      ? ""
      : serializeFileTreeSsrPayload(preloadFileTree({ ...options, ...treeSurface() }));
  const asideProps = {
    treeHtml,
    empty: listing.paths.length === 0,
    crumbs,
    label: handleLabel(crumbs),
    paneName: pane?.name ?? null,
    paths: listing.paths,
    query,
    writable,
  };
  const asideHtml = renderToString(<TreeAside {...asideProps} />);
  const data = {
    ...options,
    entry: id,
    dir: rel,
    name: basename(dir),
    selected,
    query,
    // The shelf's own props, so the island hydrates the markup above.
    aside: {
      empty: asideProps.empty,
      crumbs,
      label: asideProps.label,
      paneName: asideProps.paneName,
      ...(writable ? { writable: true } : {}),
    },
    // Read-only pages carry no write hook at all; the client reads this only
    // when the entry can accept writes.
    ...(writable ? { writable: true, editable: editablePaths } : {}),
  };
  const script =
    `window.__openxTree=${scriptSafe(data)};\n` +
    (pane?.script ?? "") +
    "\n" +
    copyScript(token) +
    "\n" +
    streamScript({ id, path: rel, index: true, writable });
  const entries = rootListing(dir, listing.paths);
  const body = renderToStaticMarkup(
    <Page
      asideHtml={asideHtml}
      empty={listing.paths.length === 0}
      crumbs={crumbs}
      pane={pane}
      notice={notice}
      paths={listing.paths}
      entries={entries}
      query={query}
      writable={writable}
      edit={selectedEdit}
    />,
  );
  return generatedPage({
    // The tab names the file too: two open pages of one directory are common.
    // The folder's own name, not the machine path: a screenshot or a bookmark
    // of this page should not carry the reader's home directory.
    title: pane === null ? basename(dir) : `${pane.name} · ${basename(dir)}`,
    lang: pane !== null && (pane.cjk === true || hasCjk(pane.content)) ? "zh-CN" : "en",
    body,
    nonce,
    script,
    assets: ["directory.js", ...(pane?.assets ?? [])],
    bodyClass: "split",
    theme,
  });
}