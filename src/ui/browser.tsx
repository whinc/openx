// The unified browser page: one tree drawer, one content header and one
// directory view shared by file entries and directory entries. What differs is
// only the default target and whether the entry may be written.

import { statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { preloadFileTree, serializeFileTreeSsrPayload } from "@pierre/trees/ssr";
import type { ReactElement } from "react";
import { renderToStaticMarkup, renderToString } from "react-dom/server";
import { getLanguage, t } from "../i18n.ts";
import { formatBytes } from "../page.ts";
import { editabilityForListing, type Editability } from "../fs-ops.ts";
import { treeListing } from "../tree.ts";
import { treeOptions, treeSurface } from "../tree-options.ts";
import { TreeAside } from "./tree-aside.tsx";

export interface BrowserTreeShell {
  /** Drawer markup placed at the start of <main>; fixed-positioned by CSS. */
  markup: string;
  /** Inline script prefix carrying the tree data. */
  script: string;
}

export interface BrowserTreeInput {
  entryId: string;
  /** Served root: for a file entry this is the file's containing directory. */
  root: string;
  /** The open file relative to root, decoded, or null for a directory view. */
  selected: string | null;
  /** The path the tree should select (a file, or a folder with a trailing slash). */
  treeSelected?: string | null;
  query: string | null;
  writable?: boolean;
}

function scriptSafe(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

export function browserTree({
  entryId,
  root,
  selected,
  treeSelected,
  query,
  writable = false,
}: BrowserTreeInput): BrowserTreeShell {
  const listing = treeListing(root, treeSelected === undefined ? selected : treeSelected);
  const editable = writable ? editabilityForListing(root, root, listing.paths).editable : undefined;
  const label = basename(root) || root;
  const paneName = selected === null ? null : basename(selected);
  const empty = listing.paths.length === 0;
  const options = treeOptions(
    listing.paths,
    listing.unloaded,
    listing.expanded,
    treeSelected === undefined ? selected : treeSelected,
    query,
  );
  const treeHtml = empty
    ? ""
    : serializeFileTreeSsrPayload(preloadFileTree({ ...options, ...treeSurface() }));
  const asideProps = {
    treeHtml,
    empty,
    label,
    paneName,
    paths: listing.paths,
    writable,
  };
  const asideHtml = renderToString(<TreeAside {...asideProps} />);
  const data = {
    ...options,
    entry: entryId,
    dir: "",
    rootPath: root,
    name: label,
    language: getLanguage(),
    selected,
    query,
    aside: {
      empty: asideProps.empty,
      label: asideProps.label,
      paneName: asideProps.paneName,
      ...(writable ? { writable: true } : {}),
    },
    ...(writable ? { writable: true, editable: editable ?? [] } : {}),
  };
  return {
    markup: `<div id="tree-aside-root">${asideHtml}</div>`,
    script: `window.__openxTree=${scriptSafe(data)};`,
  };
}

/**
 * Page actions: copy the address the reader is on, copy the pane's path, and
 * toggle that path between relative and absolute.
 */
export function copyScript(token?: string): string {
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
      if (active && typeof active.focus === "function") active.focus();
    }
    return copied;
  };
  var setPathDisplay = function (display, value) {
    var prefix = "";
    var name = value;
    if (value !== "/") {
      var trailing = value.slice(-1) === "/";
      var clean = trailing ? value.slice(0, -1) : value;
      var cut = clean.lastIndexOf("/");
      if (cut >= 0) {
        prefix = clean.slice(0, cut + 1);
        name = clean.slice(cut + 1) + (trailing ? "/" : "");
      }
    }
    var before = display.querySelector(".pane-dir-prefix");
    var after = display.querySelector(".pane-dir-name");
    if (before && after) {
      before.textContent = prefix;
      after.textContent = name;
    } else {
      display.textContent = value;
    }
    display.setAttribute("title", value);
  };
  var showPath = function (row, absolute) {
    var relativePath = row.getAttribute("data-relative") || "";
    var absolutePath = row.getAttribute("data-absolute") || "";
    var display = row.querySelector(".pane-dir");
    if (display) setPathDisplay(display, absolute ? absolutePath : relativePath);
    row.setAttribute("data-mode", absolute ? "absolute" : "relative");
    var toggles = row.querySelectorAll(".pane-path-toggle");
    for (var i = 0; i < toggles.length; i++) {
      toggles[i].textContent = absolute ? labels.relativePath : labels.absolutePath;
    }
  };
  // Delegated so a pane refreshed in place keeps both actions alive.
  document.addEventListener("click", function (event) {
    var target = event.target;
    if (!(target instanceof Element)) return;
    var more = target.closest("details.bar-more");
    if (more === null) {
      var openMore = document.querySelector("details.bar-more[open]");
      if (openMore) openMore.open = false;
    } else if (target.closest(".bar-more-panel") !== null) {
      setTimeout(function () { more.open = false; }, 0);
    }
    var linkButton = target.closest(".browser-bar button.copy");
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
  document.addEventListener("keydown", function (event) {
    if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
    var openMore = document.querySelector("details.bar-more[open]");
    if (openMore === null) return;
    event.preventDefault();
    openMore.open = false;
    var summary = openMore.querySelector("summary");
    if (summary) summary.focus();
  });
});`;
}

/** Split a path into the directory prefix and the trailing name kept visible when truncating. */
function splitPathLabel(value: string): { prefix: string; name: string } {
  if (value === "/") return { prefix: "", name: "/" };
  const trailing = value.endsWith("/");
  const clean = trailing ? value.slice(0, -1) : value;
  const cut = clean.lastIndexOf("/");
  if (cut === -1) return { prefix: "", name: clean + (trailing ? "/" : "") };
  return {
    prefix: clean.slice(0, cut + 1),
    name: clean.slice(cut + 1) + (trailing ? "/" : ""),
  };
}

function PathActions(): ReactElement {
  return (
    <>
      <button type="button" className="pane-path-copy" aria-live="polite">
        {t("pane.pathCopy")}
      </button>
      <button type="button" className="pane-path-toggle">
        {t("pane.pathToggleAbsolute")}
      </button>
      <button type="button" className="pane-path-info">
        {t("pane.pathInfo")}
      </button>
    </>
  );
}

export interface BrowserHeaderInput {
  /** The open file's path relative to the served root, decoded. */
  relativePath: string;
  /** The open file's absolute path. */
  absolutePath: string;
  name: string;
  meta: string;
  /** The folder this file lives in, as the page URL with a trailing slash. */
  back: string;
  /** The file's own canonical URL for opening without the tree; null on a directory listing. */
  openHref: string | null;
  writable?: boolean;
  edit?: Editability | null;
}

export function browserHeader({
  relativePath,
  absolutePath,
  name,
  meta,
  back,
  openHref,
  writable = false,
  edit = null,
}: BrowserHeaderInput): string {
  const { prefix, name: displayName } = splitPathLabel(relativePath);
  const header = (
    <header className="browser-bar">
      <div
        className="browser-bar-inner pane-path"
        data-relative={relativePath}
        data-absolute={absolutePath}
        data-mode="relative"
        data-info-name={name}
        data-info-meta={meta}
      >
        {openHref !== null ? (
          <span className="pane-heading">
            <h1 className="pane-title" id="pane-title" title={relativePath}>
              {name}
            </h1>
            <span className="pane-meta">{meta}</span>
          </span>
        ) : null}
        <a
          className="pane-dir"
          href={back}
          title={relativePath}
          aria-label={t("shelf.backToFolder")}
        >
          <span className="pane-dir-prefix">{prefix}</span>
          <span className="pane-dir-name">{displayName}</span>
        </a>
        <span className="pane-path-actions">
          <PathActions />
        </span>
        <span className="pane-tools">
          {writable && edit?.editable === true ? (
            <button type="button" className="edit">
              {t("pane.edit")}
            </button>
          ) : null}
          <button type="button" className="copy" aria-live="polite">
            {t("pane.copyLink")}
          </button>
          {openHref !== null ? (
            <a href={openHref} target="_blank" rel="noopener">
              {t("pane.openWithoutTree")}
            </a>
          ) : null}
          <button
            type="button"
            className="help help-inline"
            aria-haspopup="dialog"
            aria-label={t("shelf.keysAndLinks")}
          >
            ?
          </button>
        </span>
        <details className="bar-more">
          <summary className="bar-more-trigger" aria-label={t("pane.more")} title={t("pane.more")}>
            ···
          </summary>
          <div className="bar-more-panel">
            <PathActions />
            {openHref !== null ? (
              <a href={openHref} target="_blank" rel="noopener">
                {t("pane.openWithoutTree")}
              </a>
            ) : null}
            <button type="button" className="help" aria-haspopup="dialog">
              {t("shelf.keysAndLinks")}
            </button>
          </div>
        </details>
      </div>
    </header>
  );
  return renderToStaticMarkup(header);
}

/** The inline explanation shown in the body when a writable file cannot be edited. */
export function browserEditNote(edit: Editability | null): string {
  if (edit === null || edit.editable) return "";
  return renderToStaticMarkup(
    <p className="pane-edit-note" role="note">
      {edit.message ?? t("pane.editNotEditable")}
    </p>,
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

/** A tree path as a URL: segments encoded, slashes kept. */
function linkPath(path: string): string {
  return path.split("/").filter(Boolean).map((part) => encodeURIComponent(part)).join("/");
}

export interface DirectoryViewInput {
  id: string;
  /** Absolute directory being listed. */
  dir: string;
  /** The directory relative to the served root, decoded; "" is the root. */
  dirRel: string;
  /** The folder's own name, the subject of the page. */
  folder: string;
  query: string | null;
}

/** The directory's own screen: the opening ls listing, empty and filter states. */
export function directoryView({ id, dir, dirRel, folder, query }: DirectoryViewInput): string {
  let paths: string[] = [];
  try {
    paths = treeListing(dir, null).paths;
  } catch {
    paths = [];
  }
  const entries = rootListing(dir, paths);
  const files = paths.filter((path) => !path.endsWith("/"));
  const empty = paths.length === 0;
  const base = dirRel === "" ? "" : linkPath(dirRel) + "/";
  const view = (
    <div className="pane-empty">
      <h1>{folder}</h1>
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
            : `${t("pane.fileCount", { count: files.length })} · ${t("pane.folderCount", { count: paths.length - files.length })}`}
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
                        <a href={`/${id}/${base}${linkPath(entry.path)}`}>{entry.name}</a>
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
  return renderToStaticMarkup(view);
}
