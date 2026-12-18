// The directory page: a React tree on the left, the selected file on the right.
// Rendered to HTML on the server; the client bundle only hydrates the tree.

import { readdirSync, statSync } from "node:fs";
import { basename, extname, join, relative, sep } from "node:path";
import { preloadFileTree, serializeFileTreeSsrPayload } from "@pierre/trees/ssr";
import type { ReactElement } from "react";
import { renderToStaticMarkup, renderToString } from "react-dom/server";
import type { Theme } from "../config.ts";
import { getLanguage, t } from "../i18n.ts";
import { generatedPage, streamScript } from "../page.ts";
import { editabilityForListing, editabilityOfServedPath, type Editability } from "../fs-ops.ts";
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
  /** The page's directory relative to the served root, percent-encoded, no leading slash. */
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
  /** The served root, for resolving edit eligibility; defaults to `dir`. */
  servedRoot?: string;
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
 * Page actions: copy the address the reader is on (the chosen file is part of
 * its URL), copy the pane's path, and toggle that path between relative and
 * absolute.
 */
function copyScript(token?: string): string {
  const labels = {
    copied: t("copy.copied"),
    failedUseAddress: t("copy.failedUseAddress"),
    failed: t("copy.failed"),
    copyLink: t("pane.copyLink"),
    copyPath: t("pane.pathCopy"),
    absolutePath: t("pane.pathToggleAbsolute"),
    relativePath: t("pane.pathToggleRelative"),
  };
  return `addEventListener("DOMContentLoaded", function () {
  // The page's own address has had its token turned into a cookie, so a link
  // handed to another browser needs the token put back.
  var token = ${JSON.stringify(token ?? "")};
  var labels = ${JSON.stringify(labels)};
  var address = function () {
    var link = new URL(location.href);
    if (token) link.searchParams.set("token", token);
    return link.toString();
  };
  var flash = function (button, text, rest, ms) {
    button.textContent = text;
    setTimeout(function () { button.textContent = rest; }, ms);
  };
  // The async clipboard is the first move: it leaves the page's selection and
  // focus alone. The selection trick is the fallback for a browser without it,
  // a denied permission, or a prompt that never answers — a button that stays
  // mute reads as broken.
  var copy = function (value, button, rest, failedText) {
    var settled = false;
    var finish = function (copied) {
      if (settled) return;
      settled = true;
      if (copied) flash(button, labels.copied, rest, 1500);
      else flash(button, failedText, rest, 2500);
    };
    if (!navigator.clipboard) {
      finish(legacy(value));
      return;
    }
    navigator.clipboard.writeText(value).then(
      function () { finish(true); },
      function () { finish(legacy(value)); },
    );
    setTimeout(function () { if (!settled) finish(legacy(value)); }, 800);
  };
  var legacy = function (value) {
    var active = document.activeElement;
    var field = document.createElement("textarea");
    field.value = value;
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
  };
  var showPath = function (row, absolute) {
    var relativePath = row.getAttribute("data-relative") || "";
    var absolutePath = row.getAttribute("data-absolute") || "";
    var display = row.querySelector(".pane-dir");
    if (display) display.textContent = absolute ? absolutePath : relativePath;
    row.setAttribute("data-mode", absolute ? "absolute" : "relative");
    var toggle = row.querySelector(".pane-path-toggle");
    if (toggle) {
      toggle.textContent = absolute ? labels.relativePath : labels.absolutePath;
    }
  };
  // Delegated so a pane refreshed in place keeps both actions alive.
  document.addEventListener("click", function (event) {
    var target = event.target;
    if (!(target instanceof Element)) return;
    var linkButton = target.closest(".pane-head button.copy");
    if (linkButton) {
      copy(address(), linkButton, labels.copyLink, labels.failedUseAddress);
      return;
    }
    var row = target.closest(".pane-path");
    if (!row) return;
    if (target.closest(".pane-path-toggle")) {
      showPath(row, row.getAttribute("data-mode") !== "absolute");
      return;
    }
    var pathButton = target.closest(".pane-path-copy");
    if (!pathButton) return;
    var display = row.querySelector(".pane-dir");
    if (!display) return;
    copy(display.textContent || "", pathButton, labels.copyPath, labels.failed);
  });
});`;
}

/** The full path relative to the served root: context above the file name, and the way back. */
function PanePath({
  relativePath,
  absolutePath,
  back,
}: {
  relativePath: string;
  absolutePath: string;
  back: string;
}): ReactElement {
  return (
    <div
      className="pane-path"
      data-relative={relativePath}
      data-absolute={absolutePath}
      data-mode="relative"
    >
      <a className="pane-dir" href={back} title={t("shelf.backToFolder")}>
        {relativePath}
      </a>
      <span className="pane-path-actions">
        <button type="button" className="pane-path-copy" aria-live="polite">
          {t("pane.pathCopy")}
        </button>
        <button type="button" className="pane-path-toggle">
          {t("pane.pathToggleAbsolute")}
        </button>
        <button type="button" className="pane-path-info">
          {t("pane.pathInfo")}
        </button>
      </span>
    </div>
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
      type: directory ? t("pane.listing.folder") : extension || t("pane.listing.file"),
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
  pathRelative,
  pathAbsolute,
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
  /** The open file's path relative to the served root. */
  pathRelative: string;
  /** The open file's absolute path. */
  pathAbsolute: string;
}): ReactElement {
  const back = query === null ? "?" : `?q=${encodeURIComponent(query)}`;
  if (notice !== null) {
    return (
      <div className="pane-notice" role="status">
        <h1 className="pane-notice-title">{t("pane.notFoundTitle")}</h1>
        <p>{notice.text}</p>
        <p className="hint">
          {t("pane.notFoundLead")} <a href="?">{t("pane.showDirectory")}</a>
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
            {t("pane.filteredLead")}
            <span className="pane-filter-word">{query?.trim() ?? ""}</span>
            {t("pane.filteredTail")}
          </p>
          <p className="hint">
            <a href="?">{t("pane.clearFilter")}</a>
            {t("pane.clearFilterTail")}
          </p>
        </div>
        <div className="pane-listing" hidden={query !== null && query.trim() !== ""}>
          <p>{empty ? t("pane.emptyFolder") : t("pane.chooseFile")}</p>
          <p className="hint">
            {empty
              ? t("pane.emptyHint")
              : `${t("pane.fileCount", { count: fileCount })} · ${t("pane.folderCount", { count: count - fileCount })}`}
          </p>
          {entries.length === 0 ? null : (
            <>
              <table className="listing">
                <thead>
                  <tr>
                    <th>{t("pane.listing.name")}</th>
                    <th>{t("pane.listing.type")}</th>
                    <th className="size">{t("pane.listing.size")}</th>
                    <th>{t("pane.listing.modified")}</th>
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
                <p className="hint">{t("pane.listing.showing", { shown: LISTING_LIMIT, total: entries.length })}</p>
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
          <PanePath relativePath={pathRelative} absolutePath={pathAbsolute} back={back} />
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
              {t("pane.edit")}
            </button>
          ) : null}
          <button type="button" className="copy" aria-live="polite">
            {t("pane.copyLink")}
          </button>
          <a href={pane.url} target="_blank" rel="noopener">
            {t("pane.openWithoutTree")}
          </a>
          {/* the shelf's help button folds away with the shelf, so the header
              carries a second one for the narrow layout; it trails the two
              actions rather than leading them with a bare question mark */}
          <button
            type="button"
            className="help help-inline"
            aria-haspopup="dialog"
            aria-label={t("shelf.keysAndLinks")}
          >
            ?
          </button>
        </span>
      </header>
      {writable && edit !== null && !edit.editable ? (
        <p className="pane-edit-note" role="note">
          {edit.message ?? t("pane.editNotEditable")}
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
  paneRelativePath: string;
  paneAbsolutePath: string;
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
  return crumbs.length === 0 ? t("shelf.files") : crumbs[crumbs.length - 1]!.name;
}

function Page({
  asideHtml,
  empty,
  crumbs,
  pane,
  paneRelativePath,
  paneAbsolutePath,
  notice,
  paths,
  entries,
  query = null,
  writable,
  edit,
}: PageProps): ReactElement {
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
        aria-label={notice === null ? undefined : t("pane.notAvailable")}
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
          pathRelative={paneRelativePath}
          pathAbsolute={paneAbsolutePath}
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
  servedRoot,
}: DirectoryPageInput): string | null {
  try {
    readdirSync(dir);
  } catch {
    return null;
  }
  const listing = treeListing(dir, selected);
  const root = servedRoot ?? dir;
  const paneRelativePath =
    pane === null ? "" : relative(root, join(dir, pane.path)).split(sep).join("/");
  const paneAbsolutePath = pane === null ? "" : join(dir, pane.path);
  const listingEdit = writable ? editabilityForListing(root, dir, listing.paths) : null;
  const editablePaths = listingEdit?.editable ?? [];
  const selectedEdit =
    writable && pane !== null
      ? (listingEdit?.byPath.get(pane.path) ?? editabilityOfServedPath(root, dir, pane.path))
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
    rootPath: root,
    name: basename(dir),
    language: getLanguage(),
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
      paneRelativePath={paneRelativePath}
      paneAbsolutePath={paneAbsolutePath}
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
    body,
    nonce,
    script,
    assets: ["directory.js", ...(pane?.assets ?? [])],
    bodyClass: "split",
    theme,
  });
}