// The directory page: a React tree on the left, the selected file on the right.
// Rendered to HTML on the server; the client bundle only hydrates the tree.

import { readdirSync } from "node:fs";
import { basename } from "node:path";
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
  /** The filter the address carries, applied to the tree on the first paint. */
  query?: string | null;
  crumbs?: Crumb[];
  nonce?: string;
  /** The daemon's token: the copied link carries it, or a recipient sees 403. */
  token?: string;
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

/**
 * A path as place plus name: the folders it lives under are context, the file
 * itself is what the reader opened, and only the second one is emphasised.
 */
function SplitPath({ path, back }: { path: string; back: string }): ReactElement {
  const cut = path.lastIndexOf("/");
  if (cut === -1) return <>{path}</>;
  return (
    <>
      {/* The folder half is a way back to the folder: closing the file needs no
          third control next to the two that are already here. */}
      <a className="pane-dir" href={back} title="Back to the folder">
        {path.slice(0, cut + 1)}
      </a>
      {path.slice(cut + 1)}
    </>
  );
}

function Pane({
  pane,
  empty,
  notice,
  count,
  starts,
  fileCount,
  folder,
  query,
}: {
  pane: PaneView | null;
  empty: boolean;
  notice: PageNotice | null;
  count: number;
  /** The first few files, so the opening screen offers something to open. */
  starts: string[];
  /** How many files the folder holds: the offer names what it leaves out. */
  fileCount: number;
  /** The folder's name: the subject of a page with no file open. */
  folder: string;
  /** The tree's filter, so the way back to the folder keeps it. */
  query: string | null;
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
          {starts.length === 0 ? null : (
            <>
              <p className="hint">
                {fileCount > starts.length ? `A few of the ${fileCount} files here:` : "Files in this folder:"}
              </p>
              <ul className="starts">
                {starts.map((path) => (
                  <li key={path}>
                    <a href={`?file=${linkPath(path)}`}>{path}</a>
                  </li>
                ))}
              </ul>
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
          {/* A rendered document brings its own h1; the other panes need one. */}
          {pane.heading === true ? (
            <div className="pane-title" id="pane-title" title={pane.path}>
              <SplitPath path={pane.path} back={back} />
            </div>
          ) : (
            <h1 className="pane-title" id="pane-title" title={pane.path}>
              <SplitPath path={pane.path} back={back} />
            </h1>
          )}
          <span className="pane-meta">{pane.meta}</span>
        </div>
        <span className="pane-tools">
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
            aria-controls="tree-help"
            aria-label="Keys and links"
          >
            ?
          </button>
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
  /** The filter the address carries, kept by the links back to the folder. */
  query?: string | null;
  /** The page's CSP nonce, for the fold script the shelf ships inline. */
  nonce?: string;
}

/** A tree path as a URL: segments encoded, slashes kept. */
function linkPath(path: string): string {
  return path.split("/").filter(Boolean).map((part) => encodeURIComponent(part)).join("/");
}

/** The shelf's handle names the folder whose tree it holds. */
function handleLabel(crumbs: Crumb[]): string {
  return crumbs.length === 0 ? "Files" : crumbs[crumbs.length - 1]!.name;
}

/**
 * A phone folds the tree to one bar so the file can have the screen. The fold
 * runs here, between the aside and the pane, so the page never paints the tall
 * tree first and jumps; without a script the panel simply stays open.
 */
function foldScript(): string {
  return `(function () {
  var aside = document.querySelector("aside.tree");
  var handle = aside && aside.querySelector(".tree-handle");
  if (!aside || !handle) return;
  var sheet = document.getElementById("tree-help");
  // Delegated: the header's own help button is painted after this script runs.
  document.addEventListener("click", function (event) {
    var target = event.target;
    if (!target || !target.closest || !target.closest(".help")) return;
    if (sheet && typeof sheet.showModal === "function" && !sheet.open) sheet.showModal();
  });
  var hint = handle.querySelector(".handle-hint");
  var narrow = window.matchMedia("(max-width: 900px)");
  var fold = function (collapsed) {
    aside.toggleAttribute("data-collapsed", collapsed);
    handle.setAttribute("aria-expanded", collapsed ? "false" : "true");
    var button = aside.querySelector(".crumbs .fold");
    if (button) button.setAttribute("aria-expanded", collapsed ? "false" : "true");
    if (hint) hint.textContent = collapsed ? "Browse" : "Hide";
  };
  if (aside.hasAttribute("data-file") && narrow.matches) fold(true);
  // Two controls, one state: the bar opens the shelf, the crumbs row closes it.
  var controls = aside.querySelectorAll(".tree-handle, .crumbs .fold");
  for (var i = 0; i < controls.length; i++) {
    controls[i].addEventListener("click", function () {
      fold(!aside.hasAttribute("data-collapsed"));
    });
  }
  // Turning the phone sideways gives the tree its own column back; narrowing a
  // window with a file open folds it, the same way a phone starts.
  narrow.addEventListener("change", function (event) {
    if (!event.matches) fold(false);
    else if (aside.hasAttribute("data-file")) fold(true);
  });
})();`;
}

function Page({ treeHtml, empty, crumbs, pane, notice, paths, query = null, nonce }: PageProps): ReactElement {
  // The opening screen offers the first few files: a pane that is only a
  // sentence leaves the one useful action inside a 280px column.
  const files = paths.filter((path) => !path.endsWith("/"));
  // A README is the file a stranger wants first; the rest keep the tree's order.
  const readme = files.findIndex((path) => /(^|\/)(readme|index)\.[a-z]+$/i.test(path));
  if (readme > 0) files.unshift(files.splice(readme, 1)[0]!);
  const starts = pane === null && notice === null ? files.slice(0, 4) : [];
  // The folder the reader is in, as a link: with a file open it is the way back
  // to the listing, and it keeps whatever filter they had.
  const back = query === null ? "?" : `?q=${encodeURIComponent(query)}`;
  return (
    <div className="split">
      <aside className="tree" aria-label="Directory tree" data-file={pane === null ? undefined : ""}>
        {empty ? null : (
          <button
            type="button"
            className="tree-handle"
            aria-expanded="true"
            aria-controls="tree-panel"
          >
            <span className="handle-icon" aria-hidden="true">
              ☰
            </span>
            <span className="handle-label">
              {handleLabel(crumbs)}
              {pane === null ? "" : ` / ${pane.name}`}
            </span>
            <span className="handle-hint">Hide</span>
          </button>
        )}
        <div className="tree-panel" id="tree-panel">
          <nav className="crumbs" aria-label="Breadcrumb">
            <span className="prompt" aria-hidden="true">
              ❯{" "}
            </span>
            {crumbs.map((crumb, index) => (
              <span key={crumb.href}>
              {index === crumbs.length - 1 ? (
                pane === null ? (
                  <span className="here">{crumb.name}</span>
                ) : (
                  <a className="here" href={back} title="Back to the folder">
                    {crumb.name}
                  </a>
                )
              ) : (
                <a href={crumb.href}>{crumb.name}</a>
              )}
                {index === crumbs.length - 1 ? "" : " / "}
              </span>
            ))}
            {/* The shelf's other half: on a phone the crumbs row is the header
                while the tree is open, and this is how it folds again. */}
            <button
              type="button"
              className="help"
              aria-haspopup="dialog"
              aria-controls="tree-help"
              aria-label="Keys and links"
            >
              ?
            </button>
            {empty ? null : (
              <button
                type="button"
                className="fold"
                aria-controls="tree-panel"
                aria-expanded="true"
                aria-label="Hide the file tree"
              >
                Hide
              </button>
            )}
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
            ↑↓ move · ↵ open
            <br />
            / filter · ? help
          </p>
        </div>
        <dialog className="help-sheet" id="tree-help" aria-labelledby="tree-help-title">
          <h2 id="tree-help-title">
            <span className="keys-only">Keys and links</span>
            {/* a phone has rows, not keys */}
            <span className="touch-only">Rows and links</span>
          </h2>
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
          <p className="touch-only">Tap a row to open it; a folder opens in place, and the filter above the tree narrows the list.</p>
          <p>The address is the file: it carries the file and the filter. Copy link hands that address to someone — the link carries this daemon's key, so whoever holds it can read what you have open until openx stops.</p>
          <p>Open without the tree reads the file in a tab of its own, with no shelf beside it.</p>
          <form method="dialog">
            <button>Close</button>
          </form>
        </dialog>
        {/* The shelf's fold runs before this pane is painted: see foldScript. */}
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: foldScript() }} />
      </aside>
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
          starts={starts}
          fileCount={files.length}
          folder={handleLabel(crumbs)}
          query={query}
        />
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
  query = null,
  nonce,
  token,
}: DirectoryPageInput): string | null {
  try {
    readdirSync(dir);
  } catch {
    return null;
  }
  const listing = treeListing(dir, selected);
  const options = treeOptions(listing.paths, listing.unloaded, listing.expanded, selected, query);
  const treeHtml =
    listing.paths.length === 0
      ? ""
      : serializeFileTreeSsrPayload(preloadFileTree({ ...options, ...treeSurface() }));
  const data = { ...options, entry: id, dir: rel, name: basename(dir), selected, query };
  const script =
    `window.__openxTree=${scriptSafe(data)};\n` +
    (pane?.script ?? "") +
    "\n" +
    copyScript(token) +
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
      query={query}
      nonce={nonce}
    />,
  );
  return generatedPage({
    // The tab names the file too: two open pages of one directory are common.
    // The folder's own name, not the machine path: a screenshot or a bookmark
    // of this page should not carry the reader's home directory.
    title: pane === null ? basename(dir) : `${pane.name} · ${basename(dir)}`,
    lang: pane !== null && hasCjk(pane.content) ? "zh-CN" : "en",
    body,
    nonce,
    script,
    assets: ["directory.js", ...(pane?.assets ?? [])],
    bodyClass: "split",
  });
}