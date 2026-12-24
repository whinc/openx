// The unified browser page: one tree drawer, one content header and one
// directory view shared by file entries and directory entries. What differs is
// only the default target and whether the entry may be written.

import { statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { preloadFileTree, serializeFileTreeSsrPayload } from "@pierre/trees/ssr";
import type { ReactElement } from "react";
import { renderToStaticMarkup, renderToString } from "react-dom/server";
import { getLanguage, t } from "../i18n.ts";
import { formatBytes } from "../format.ts";
import { editabilityForListing, type Editability } from "../fs-ops.ts";
import { keepSetFor, ListingPolicy } from "../listing-policy.ts";
import {
  encodePath,
  entryDirHref,
  entryFileHref,
  entryRootHref,
  type EntryKind,
  type TreeData,
} from "../browser-contract.ts";
import { treeListing } from "../tree.ts";
import { treeOptions, treeSurface } from "../tree-options.ts";
import { DEFAULT_TREE_FILTERS, defaultTreeView, type TreeViewState } from "../tree-prefs.ts";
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
  /** Entry kind decides the drawer default: directory entries open pinned, file entries stay folded. */
  entryKind?: EntryKind;
  /** Hide entries matched by .gitignore rules; the server renders this config default. */
  gitignore?: boolean;
  /** Hide dotfiles and dotfolders in addition to the fixed VCS/OS excludes. */
  hideHidden?: boolean;
  /** The page directory relative to root for a directory URL, including an in-place README. */
  directoryTarget?: string;
  /** The drawer choice remembered in the request cookie, or null for the default. */
  treeView?: TreeViewState | null;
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
  entryKind = "file",
  gitignore = DEFAULT_TREE_FILTERS.gitignore,
  hideHidden = DEFAULT_TREE_FILTERS.hideHidden,
  directoryTarget,
  treeView = null,
}: BrowserTreeInput): BrowserTreeShell {
  const target = treeSelected === undefined ? selected : treeSelected;
  const keep = keepSetFor(target);
  const policy = new ListingPolicy({
    root,
    filters: { gitignore, hideHidden },
    keep: (path) => keep.has(path),
  });
  const listing = treeListing(root, target, { gitignore, hideHidden, policy });
  const editable = writable ? editabilityForListing(root, root, listing.paths).editable : undefined;
  const label = basename(root) || root;
  const paneName = selected === null ? null : basename(selected);
  const empty = listing.paths.length === 0;
  let ignoredTarget = false;
  let ignoredIsDir = false;
  if (directoryTarget !== undefined) {
    const bare = directoryTarget.replace(/\/+$/, "");
    const dirIgnored = bare !== "" && policy.ignores(bare, true);
    const readmeIgnored = selected !== null && policy.ignores(selected.replace(/\/+$/, ""), false);
    ignoredTarget = dirIgnored || readmeIgnored;
    ignoredIsDir = selected === null || dirIgnored;
  } else if (selected !== null) {
    ignoredTarget = policy.ignores(selected.replace(/\/+$/, ""), false);
  } else if (target !== null && target !== undefined) {
    const bare = target.replace(/\/+$/, "");
    ignoredIsDir = true;
    ignoredTarget = bare !== "" && policy.ignores(bare, true);
  }
  const options = treeOptions(
    listing.paths,
    listing.unloaded,
    listing.expanded,
    target,
    query,
  );
  const treeHtml = empty
    ? ""
    : serializeFileTreeSsrPayload(
        preloadFileTree({ ...options, ...treeSurface(true, new Set(listing.ignored)) }),
      );
  const remembered = treeView !== null;
  const initialView = treeView ?? defaultTreeView(entryKind);
  const rootHref = entryRootHref(entryId, query);
  const asideProps = {
    treeHtml,
    empty,
    label,
    rootHref,
    paneName,
    paths: listing.paths,
    writable,
    entryKind,
    gitignore,
    hideHidden,
    initialView,
    remembered,
  };
  const asideHtml = renderToString(<TreeAside {...asideProps} />);
  const data: TreeData = {
    ...options,
    entry: entryId,
    dir: "",
    rootPath: root,
    name: label,
    language: getLanguage(),
    selected,
    query,
    entryKind,
    gitignore,
    hideHidden,
    hiddenByDirectory: listing.hiddenByDirectory,
    ignoredPaths: listing.ignored,
    ignoredTarget,
    ignoredIsDir,
    aside: {
      empty: asideProps.empty,
      label: asideProps.label,
      rootHref: asideProps.rootHref,
      paneName: asideProps.paneName,
      entryKind,
      gitignore,
      hideHidden,
      initialView,
      remembered,
      ...(writable ? { writable: true } : {}),
    },
    ...(writable ? { writable: true, editable: editable ?? [] } : {}),
  };
  return {
    markup: `<div id="tree-aside-root">${asideHtml}</div>`,
    script: `window.__openxTree=${scriptSafe(data)};`,
  };
}

/** Page actions: copy the pane's path. */
export function copyScript(): string {
  const labels = {
    copied: t("copy.copied"),
    failed: t("copy.failed"),
    copyPath: t("pane.pathCopy"),
  };
  return `addEventListener("DOMContentLoaded", function () {
  var labels = ${JSON.stringify(labels)};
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
  // Delegated so a pane refreshed in place keeps the path action alive.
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
    var pathButton = target.closest(".pane-path-copy");
    if (!pathButton) return;
    var row = target.closest(".pane-path");
    if (!row) return;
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
  /** True for a file or README page; false for a directory listing with its own heading. */
  file?: boolean;
  writable?: boolean;
  edit?: Editability | null;
}

export function browserHeader({
  relativePath,
  absolutePath,
  name,
  meta,
  back,
  file = true,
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
        data-info-name={name}
        data-info-meta={meta}
      >
        {file ? (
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
          aria-label={`${relativePath} · ${t("shelf.backToFolder")}`}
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
        </span>
        <details className="bar-more">
          <summary className="bar-more-trigger" aria-label={t("pane.more")} title={t("pane.more")}>
            ···
          </summary>
          <div className="bar-more-panel">
            <PathActions />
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

export interface DirectoryViewInput {
  id: string;
  /** Absolute directory being listed. */
  dir: string;
  /** The entry root a .gitignore rule set belongs to; defaults to the listed dir. */
  root?: string;
  /** The directory relative to the served root, decoded; "" is the root. */
  dirRel: string;
  /** The folder's own name, the subject of the page. */
  folder: string;
  query: string | null;
  /** Hide entries matched by .gitignore rules; on by default for filters passed explicitly. */
  gitignore?: boolean;
  /** Hide dotfiles and dotfolders in addition to the fixed VCS/OS excludes. */
  hideHidden?: boolean;
}

/** The directory's own screen: the opening ls listing, empty and filter states. */
export function directoryView({
  id,
  dir,
  root = dir,
  dirRel,
  folder,
  query,
  gitignore = DEFAULT_TREE_FILTERS.gitignore,
  hideHidden = DEFAULT_TREE_FILTERS.hideHidden,
}: DirectoryViewInput): string {
  let paths: string[] = [];
  let ignored = new Set<string>();
  let hiddenCount = 0;
  try {
    const options = { root, compactChains: false };
    const listed = treeListing(dir, null, { ...options, gitignore, hideHidden });
    paths = listed.paths;
    ignored = new Set(listed.ignored);
    hiddenCount = listed.hiddenByDirectory[""] ?? 0;
  } catch {
    paths = [];
    hiddenCount = 0;
  }
  const [hiddenBefore, hiddenAfter = ""] = t("pane.hiddenEntries", { count: hiddenCount }).split("{{settings}}");
  const entries = rootListing(dir, paths);
  const files = paths.filter((path) => !path.endsWith("/"));
  const empty = paths.length === 0;
  const hrefFor = (rel: string, dir: boolean): string => {
    const full = dirRel === "" ? rel : `${dirRel}/${rel}`;
    return dir ? entryDirHref(id, full) : entryFileHref(id, full);
  };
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
        {hiddenCount > 0 ? (
          <p className="hint pane-hidden-note">
            {hiddenBefore}
            <button type="button" className="pane-settings-link">
              {t("settings.entry")}
            </button>
            {hiddenAfter}
          </p>
        ) : null}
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
                  <tr key={entry.path} data-ignored={ignored.has(entry.path) ? "true" : undefined}>
                    <td className="name">
                      <a href={hrefFor(entry.path, entry.dir)}>
                        {entry.dir ? `${entry.name}/` : entry.name}
                      </a>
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
