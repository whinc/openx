// The only client code a directory page runs: it hydrates the tree the server
// rendered, fetches a folder's children when it is opened, and turns a file
// selection into the page's own URL. Nothing else on the page is interactive.

import {
  FileTree,
  type ContextMenuItem,
  type ContextMenuOpenContext,
  type FileTreeDropContext,
  type FileTreeDropResult,
  type FileTreeRenameEvent,
} from "@pierre/trees";
import { setLanguage, t, type Language } from "../i18n.ts";
import { treeSurface, writeTreeCSS } from "../tree-options.ts";
import {
  readGitignore,
  readHidden,
  TREE_GITIGNORE_EVENT,
  TREE_HIDDEN_EVENT,
  writeGitignore,
  writeHidden,
} from "../tree-prefs.ts";
import type { EntryKind } from "../shared.ts";
import { mountAside, type AsideData } from "./aside.ts";
import { askConfirm } from "./confirm.tsx";
import {
  createSelectedReveal,
  directoryUrlFor,
  isFolderLinkClick,
  joinRel,
  parentTreeDir,
  partitionChildLoad,
  remapEditableForDuplicate,
  remapSelectedPath,
  remapTreePath,
  relativeToPage,
  stripTrailingSlash,
} from "./directory-helpers.ts";
import { askMove } from "./move.tsx";
import { openTreeMenu, type OpenTreeMenuHandle, type TreeMenuSection } from "./tree-menu.tsx";

interface TreeData {
  id: string;
  paths: string[];
  unloadedDirectories: string[];
  initialExpandedPaths: string[];
  initialSelectedPaths: string[];
  entry: string;
  /** The page's directory, entry-relative and already percent-encoded. */
  dir: string;
  /** The served root as an absolute path, for the pane's absolute-path toggle. */
  rootPath: string;
  /** The folder's own name, for the tree's accessible name. */
  name: string;
  /** The configured UI language for the client's own messages. */
  language: Language;
  /** The filter the address carried, restored on the first paint. */
  query: string | null;
  selected: string | null;
  /** The shelf island's props. */
  aside: AsideData;
  /** Present only on a writable directory entry; absent on read-only pages. */
  writable?: boolean;
  /** Tree-relative file paths the server found editable; absent on read-only pages. */
  editable?: string[];
  /** The entry kind, and the config defaults for hiding .gitignore matches and dotfiles. */
  entryKind: EntryKind;
  gitignore: boolean;
  hideHidden: boolean;
  /** Hidden direct entries per listed directory, for the filter count notice. */
  hiddenByDirectory?: Record<string, number>;
  /** Visible tree paths matched by a .gitignore rule, for the muted row style. */
  ignoredPaths?: string[];
  /** Whether the current page target is itself ignored by .gitignore. */
  ignoredTarget: boolean;
  ignoredIsDir: boolean;
}

interface ChildPage {
  paths: string[];
  unloadedDirectories: string[];
  editable?: string[];
  hidden?: number;
  ignored?: string[];
}

interface EditBaseline {
  mtimeMs: number;
  size: number;
}

interface EditPayload {
  ok?: boolean;
  content?: string;
  baseline?: EditBaseline;
  message?: string;
}

const EDIT_PENDING_KEY = "openx-edit-pending";

function isEditBaseline(value: unknown): value is EditBaseline {
  if (value === null || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.mtimeMs === "number" &&
    Number.isFinite(record.mtimeMs) &&
    typeof record.size === "number" &&
    Number.isInteger(record.size) &&
    record.size >= 0
  );
}

const FOCUS_KEY = "openx-tree-focus";
/** Which folders are open, remembered per page so a file does not close them. */
const EXPANDED_KEY = "openx-tree-open";

function segment(path: string): string {
  return path.split("/").map((part) => encodeURIComponent(part)).join("/");
}

/** The daemon encodes this way in /__tree paths and SSE change events. */
function encodeRelPath(path: string): string {
  return path
    .split("/")
    .map((part) => encodeURIComponent(part).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase()))
    .join("/");
}

function decodePath(path: string): string {
  return path
    .split("/")
    .filter(Boolean)
    .map((part) => decodeURIComponent(part))
    .join("/");
}

/** The page's own URL for a file or folder, with the slashes left readable. */
function urlFor(file: string): string {
  const url = new URL(window.location.href);
  // The filter travels with the reader: opening a file from a narrowed list
  // must not reopen the whole folder.
  const query = url.searchParams.get("q");
  url.pathname = "/" + data!.entry + "/" + segment(file);
  url.search = query === null || query === "" ? "" : "?q=" + encodeURIComponent(query);
  return url.toString();
}

/** The directory URL of a folder relative to the entry root. */
function dirUrl(dir: string): string {
  const url = new URL(window.location.href);
  const query = url.searchParams.get("q");
  url.pathname = "/" + data!.entry + "/" + (dir === "" ? "" : segment(dir) + "/");
  url.search = query === null || query === "" ? "" : "?q=" + encodeURIComponent(query);
  return url.toString();
}

function remembered(key: string): string[] {
  try {
    const raw = sessionStorage.getItem(key);
    if (raw === null) return [];
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function remember(key: string, paths: string[]): void {
  try {
    // A deep tree would otherwise grow this until the tab closes.
    sessionStorage.setItem(key, JSON.stringify(paths.slice(-200)));
  } catch {
    // storage may be full or disabled; the tree simply reopens closed
  }
}

/** The element inside the tree that actually scrolls, if it is overflowing. */
function scrollerOf(host: HTMLElement): HTMLElement | null {
  const root = host.shadowRoot;
  if (root === null) return null;
  for (const element of root.querySelectorAll<HTMLElement>("*")) {
    if (element.scrollHeight - element.clientHeight > 2) return element;
  }
  return null;
}

function boot(data: TreeData): void {
  const host = document.querySelector<HTMLElement>("file-tree-container");
  if (host === null) return;
  const treeHost = document.querySelector<HTMLElement>(".tree-host");
  const storageKey = `${EXPANDED_KEY}:${data.entry}:${data.dir}`;
  // The saved browser choice wins; the server cookie/config rendered the first paint.
  let hideIgnored = readGitignore(data.gitignore);
  let hideHidden = readHidden(data.hideHidden);
  const hiddenByDirectory = new Map<string, number>(Object.entries(data.hiddenByDirectory ?? {}));
  // Status lines live outside the React island: created here so hydration and
  // later shelf re-renders never overwrite them.
  const hiddenNote = document.createElement("p");
  hiddenNote.className = "tree-hidden-note";
  hiddenNote.setAttribute("role", "status");
  hiddenNote.hidden = true;
  treeHost?.insertAdjacentElement("afterend", hiddenNote);
  const updateHiddenNote = (): void => {
    let total = 0;
    for (const count of hiddenByDirectory.values()) total += count;
    hiddenNote.hidden = total === 0;
    hiddenNote.textContent = total === 0 ? "" : t("tree.hiddenCount", { count: total });
  };
  updateHiddenNote();
  // What the tree knows about, for the "no matches" line: the first paint's
  // paths plus every folder the reader has opened.
  const knownTreePaths = new Set(data.paths);
  const ignoredPaths = new Set(data.ignoredPaths ?? []);
  const syncMountedIgnoredRows = (): void => {
    const root = host.shadowRoot;
    if (root === null) return;
    for (const row of root.querySelectorAll<HTMLElement>('[role="treeitem"]')) {
      const path = row.getAttribute("data-item-path");
      if (path === null) continue;
      if (ignoredPaths.has(path)) row.setAttribute("data-ignored", "true");
      else row.removeAttribute("data-ignored");
    }
  };
  // Re-read the affected directories with every entry shown, so a row created,
  // copied or moved gets the current .gitignore verdict rather than the old one.
  const refreshIgnoredDirs = async (dirs: Set<string>): Promise<void> => {
    if (dirs.size === 0) return;
    const trail = data.dir === "" ? "" : data.dir + "/";
    await Promise.all(
      [...dirs].map(async (directory) => {
        try {
          const response = await fetch(
            `/__tree/${data.entry}/${trail}${directory === "" ? "" : segment(directory)}?gitignore=0&hidden=0`,
          );
          if (!response.ok) return;
          const page = (await response.json()) as ChildPage;
          const ignoredHere = new Set(page.ignored ?? []);
          for (const path of page.paths) {
            const full = directory + path;
            if (ignoredHere.has(path)) ignoredPaths.add(full);
            else ignoredPaths.delete(full);
          }
        } catch {
          // a styling refresh must not fail the write that already succeeded
        }
      }),
    );
    syncMountedIgnoredRows();
  };
  const refreshIgnoredForPaths = (paths: Iterable<string>): Promise<void> => {
    const dirs = new Set<string>();
    for (const path of paths) dirs.add(parentTreeDir(path));
    return refreshIgnoredDirs(dirs);
  };
  // Files the server said are editable, keyed the way the tree names them.
  // The row menu offers Edit only for members of this set.
  const editablePaths = new Set(data.editable ?? []);
  const makeStatus = (className: string, textClassName: string, retryClassName: string, text: string) => {
    const line = document.createElement("p");
    line.className = className;
    line.setAttribute("role", "status");
    line.hidden = true;
    const span = document.createElement("span");
    span.className = textClassName;
    span.textContent = text;
    const button = document.createElement("button");
    button.type = "button";
    button.className = retryClassName;
    button.textContent = t("common.retry");
    button.hidden = true;
    line.append(span, button);
    return { line, span, button };
  };
  const noMatchStatus = makeStatus("tree-nomatch", "tree-nomatch-text", "tree-nomatch-retry", t("tree.noMatch"));
  const retryStatus = makeStatus("tree-retry", "tree-retry-text", "tree-retry-button", t("tree.couldNotOpenFolder"));
  retryStatus.button.hidden = false;
  if (treeHost !== null) {
    treeHost.insertAdjacentElement("afterend", retryStatus.line);
    treeHost.insertAdjacentElement("afterend", noMatchStatus.line);
  }
  const { line: folderRetry, span: folderRetryText, button: folderRetryButton } = retryStatus;
  const { line: noMatch, span: noMatchText, button: noMatchRetry } = noMatchStatus;
  let failedDirectory: string | null = null;
  let findTimer: ReturnType<typeof setTimeout> | undefined;
  // Which query owns the list: a slow answer for an older one must not land on
  // top of the one the reader typed since.
  let findSequence = 0;
  // The filter in force. A row the query hid is still in the model and still
  // selected, so without this an Enter on an empty list opens that stale file.
  let activeQuery = "";
  // The row a modified click just opened in another tab. Declared here, with
  // the rest of the state: the selection listener below runs during hydration
  // too, and a later `let` would leave it in the temporal dead zone.
  let secondTab = { path: "", at: 0 };
  // The chosen row is revealed once on arrival; later folder loads must not
  // scroll the reader back to it while they are browsing elsewhere in the tree.
  const selectedReveal = createSelectedReveal(data.selected);
  // Whether a row is on screen. A filtered-out row keeps its model entry and
  // its selection, so visibility — not the query string — is what decides
  // whether opening it is the reader's doing.
  const rowVisible = (path: string): boolean => {
    const row = host.shadowRoot?.querySelector<HTMLElement>(`[data-item-path="${CSS.escape(path)}"]`);
    if (row === null || row === undefined) return false;
    return row.getBoundingClientRect().height > 0;
  };
  const expanded = new Set<string>(data.initialExpandedPaths);
  for (const path of remembered(storageKey)) expanded.add(path);
  // One filter routine, used by the box and by a query the address carried in.
  const applySearch = (raw: string): void => {
    const value = raw;
    const query = raw.trim();
    activeQuery = query;
    // The address carries the filter, so a reload or a copied link keeps it.
    const address = new URL(window.location.href);
    if (query === "") address.searchParams.delete("q");
    else address.searchParams.set("q", query);
    history.replaceState(null, "", address.toString());
    // The pane repeats the filter; it is server-painted, so a live query left
    // it counting files the tree no longer showed.
    const filteredBlock = document.querySelector<HTMLElement>(".pane-filtered");
    const listingBlock = document.querySelector<HTMLElement>(".pane-listing");
    if (filteredBlock !== null && listingBlock !== null) {
      filteredBlock.hidden = query === "";
      listingBlock.hidden = query !== "";
      const word = filteredBlock.querySelector<HTMLElement>(".pane-filter-word");
      if (word !== null) word.textContent = query;
    }
    // A filter that finds nothing would otherwise leave the unfiltered list
    // on screen and contradict its own message, so the list steps aside.
    // `pending` says the daemon is still looking below this level: the line
    // then reports the search instead of a dead end the reader did not reach.
    const show = (hit: boolean, pending = false, failed = false): void => {
      noMatch.hidden = hit;
      noMatch.toggleAttribute("data-pending", !hit && pending);
      if (!hit) {
        noMatchText.textContent = pending
          ? t("tree.lookingFurther", { value })
          : failed
            ? t("tree.searchFailed", { value })
            : t("tree.noMatchValue", { value });
        noMatchRetry.hidden = !failed;
      } else {
        noMatchRetry.hidden = true;
      }
      // Only the rows are hidden: the filter box itself must survive a query
      // that found nothing, or the reader cannot edit or clear it.
      host.toggleAttribute("data-nomatches", !hit);
      treeHost?.toggleAttribute("data-nomatches", !hit);
    };
    if (query === "") {
      findSequence++;
      clearTimeout(findTimer);
      show(true);
      return;
    }
    const local = [...knownTreePaths].some((path) => {
      const name = path.split("/").filter(Boolean).pop() ?? "";
      return name.toLowerCase().includes(query.toLowerCase());
    });
    // Even one letter asks the daemon: a match in a folder nobody has opened
    // yet is still a match, and a list that quietly stops at the loaded rows
    // would be wrong without saying so.
    const deep = query.length >= 1;
    show(local, deep);
    if (!deep) return;
    // The tree only filters what it has loaded; ask the daemon for names
    // further down, then hand it the paths so the filter can find them.
    const ticket = ++findSequence;
    clearTimeout(findTimer);
    findTimer = setTimeout(() => {
      const trail = data.dir === "" ? "" : data.dir + "/";
      void fetch(
        `/__tree/${data.entry}/${trail}?q=${encodeURIComponent(query)}&gitignore=${hideIgnored ? 1 : 0}&hidden=${hideHidden ? 1 : 0}`,
      )
        .then((response) =>
          response.ok ? (response.json() as Promise<{ paths: string[]; ignored?: string[] }>) : { paths: [] },
        )
        .then((page) => {
          // An answer for a query the reader has already replaced is dropped,
          // or the list would end up showing a search nobody asked for.
          if (ticket !== findSequence) return;
          for (const path of page.ignored ?? []) ignoredPaths.add(path);
          for (const path of page.paths) {
            if (knownTreePaths.has(path)) continue;
            knownTreePaths.add(path);
            try {
              model.add(path);
            } catch {
              // a path that appeared and vanished again is simply not added
            }
          }
          show(page.paths.length > 0);
        })
        .catch(() => {
          if (ticket === findSequence) show(false, false, true);
        });
    }, 180);
  };

  const pageDir = decodePath(data.dir);
  let suppressSelection = false;
  let dragActive = false;
  const dialogOpen = (): boolean =>
    document.querySelector('[data-slot="dialog-content"], [data-slot="alert-dialog-content"]') !== null;
  const inDialogPath = (event: Event): boolean =>
    event.composedPath().some((node) => {
      const slot = (node as HTMLElement)?.getAttribute?.("data-slot");
      return slot === "dialog-content" || slot === "alert-dialog-content";
    });
  const withSelectionGuard = <T,>(fn: () => T): T => {
    suppressSelection = true;
    try {
      return fn();
    } finally {
      suppressSelection = false;
    }
  };
  const selectOnly = (path: string, focus = false): void => {
    withSelectionGuard(() => {
      for (const selected of model.getSelectedPaths()) {
        if (selected !== path) model.getItem(selected)?.deselect();
      }
      const item = model.getItem(path);
      if (item === null) return;
      if (!item.isSelected()) item.select();
      if (focus) item.focus();
    });
  };
  const writeStatus = document.querySelector<HTMLElement>(".tree-write-status");
  const showWriteError = (message: string): void => {
    if (writeStatus === null) return;
    writeStatus.textContent = message;
    writeStatus.hidden = false;
    delete writeStatus.dataset.state;
  };
  const showWriteBusy = (message: string): void => {
    if (writeStatus === null) return;
    writeStatus.textContent = message;
    writeStatus.hidden = false;
    writeStatus.dataset.state = "busy";
  };
  const clearWriteError = (): void => {
    if (writeStatus === null) return;
    writeStatus.textContent = "";
    writeStatus.hidden = true;
    delete writeStatus.dataset.state;
  };
  /** Tells this page's change stream that a path came from its own action. */
  const markOwnChange = (entryRelPath: string): void => {
    const encoded = encodeRelPath(entryRelPath);
    const deadline = Date.now() + 5000;
    const bridge = window as unknown as { __openxOwnChanges?: Record<string, number> };
    if (bridge.__openxOwnChanges === undefined) bridge.__openxOwnChanges = {};
    bridge.__openxOwnChanges[encoded] = deadline;
    // The save path reloads the page to show the fresh preview; storing the
    // own-change marker in this tab's sessionStorage keeps its watcher echo
    // suppressed across that reload without hiding other tabs' banners.
    try {
      const raw = sessionStorage.getItem("openx-own-changes");
      const stored = raw === null ? {} : (JSON.parse(raw) as Record<string, number>);
      if (stored !== null && typeof stored === "object" && !Array.isArray(stored)) {
        const now = Date.now();
        for (const key of Object.keys(stored)) {
          if (typeof stored[key] !== "number" || stored[key]! <= now) delete stored[key];
        }
        stored[encoded] = deadline;
        sessionStorage.setItem("openx-own-changes", JSON.stringify(stored));
      }
    } catch {
      // storage may be full or disabled; the in-memory marker still works
    }
  };
  const clearOwnChange = (entryRelPath: string): void => {
    const encoded = encodeRelPath(entryRelPath);
    const bridge = window as unknown as { __openxOwnChanges?: Record<string, number> };
    if (bridge.__openxOwnChanges !== undefined) delete bridge.__openxOwnChanges[encoded];
    try {
      const raw = sessionStorage.getItem("openx-own-changes");
      if (raw !== null) {
        const stored = JSON.parse(raw) as Record<string, number>;
        if (stored !== null && typeof stored === "object" && !Array.isArray(stored)) {
          delete stored[encoded];
          sessionStorage.setItem("openx-own-changes", JSON.stringify(stored));
        }
      }
    } catch {
      // nothing to clear
    }
  };
  /** Marks a whole copied subtree as this tab's own so its watcher burst stays quiet. */
  const markOwnSubtreeChange = (entryRelPath: string): void => {
    const bridge = window as unknown as { __openxOwnChanges?: Record<string, number> };
    if (bridge.__openxOwnChanges === undefined) bridge.__openxOwnChanges = {};
    bridge.__openxOwnChanges[encodeRelPath(entryRelPath.replace(/\/+$/, "")) + "/"] = Date.now() + 5000;
  };
  interface WriteResponse<T> {
    ok: boolean;
    status: number;
    payload: T;
  }
  async function writeRequest<T extends { ok?: boolean; message?: string }>(
    body: Record<string, unknown>,
  ): Promise<WriteResponse<T>> {
    try {
      const response = await fetch("/__write/" + data.entry, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify(body),
      });
      let payload = {} as T;
      try {
        payload = (await response.json()) as T;
      } catch {
        // a non-JSON answer falls into the generic message at the call site
      }
      return { ok: response.ok && payload.ok === true, status: response.status, payload };
    } catch {
      return { ok: false, status: 0, payload: {} as T };
    }
  }
  const parentFor = (item: ContextMenuItem | null): string => {
    const bare = item === null ? "" : item.path.replace(/\/+$/, "");
    let inside = bare;
    if (item !== null && item.kind === "file") {
      const cut = bare.lastIndexOf("/");
      inside = cut === -1 ? "" : bare.slice(0, cut);
    }
    return joinRel(pageDir, inside);
  };
  const canonicalTree = (path: string, isFolder: boolean): string =>
    isFolder ? stripTrailingSlash(path) + "/" : stripTrailingSlash(path);
  const nameOf = (path: string): string => {
    const bare = stripTrailingSlash(path);
    return bare.slice(bare.lastIndexOf("/") + 1);
  };
  const treePathForServed = (entryPath: string): string => relativeToPage(entryPath, pageDir) ?? entryPath;
  const servedPathForTree = (treePath: string): string => joinRel(pageDir, stripTrailingSlash(treePath));
  const revealTreePath = (treePath: string): void => {
    const parts = stripTrailingSlash(treePath).split("/").filter(Boolean);
    let trail = "";
    for (let index = 0; index < parts.length - 1; index++) {
      trail += parts[index] + "/";
      if (!knownTreePaths.has(trail)) {
        knownTreePaths.add(trail);
        try {
          model.add(trail);
        } catch {
          // an ancestor that already exists is fine
        }
      }
      const ancestor = model.getItem(trail);
      if (ancestor !== null && "expand" in ancestor && !ancestor.isExpanded()) ancestor.expand();
    }
    knownTreePaths.add(treePath);
    try {
      model.add(treePath);
    } catch {
      // the loader may have brought it in already
    }
  };
  let creating = false;
  let pendingCreateEdit: string | null = null;
  async function createAt(parentEntryRel: string, kind: "file" | "dir"): Promise<void> {
    if (creating) return;
    creating = true;
    clearWriteError();
    try {
      const { ok, payload } = await writeRequest<{ path?: string; message?: string }>({
        op: "create",
        parent: parentEntryRel,
        kind,
      });
      if (!ok || typeof payload.path !== "string") {
        showWriteError(payload.message || t("error.createFailed"));
        return;
      }
      const entryPath = payload.path;
      markOwnChange(entryPath);
      const rel = treePathForServed(entryPath);
      const treePath = canonicalTree(rel, kind === "dir");
      if (kind === "file") editablePaths.add(treePath);
      await refreshIgnoredForPaths([treePath]);
      revealTreePath(treePath);
      selectOnly(treePath, true);
      model.scrollToPath(treePath, { focus: false, offset: "nearest" });
      if (kind === "file") {
        pendingCreateEdit = treePath;
        if (!startRenaming(treePath)) void finishPendingCreateEdit();
      } else {
        startRenaming(treePath);
      }
    } catch {
      showWriteError(t("error.createFailed"));
    } finally {
      creating = false;
    }
  }
  let duplicating = false;
  async function duplicateAt(treeSourcePath: string): Promise<void> {
    if (duplicating) return;
    duplicating = true;
    clearWriteError();
    try {
      const entrySource = joinRel(pageDir, stripTrailingSlash(treeSourcePath));
      const { ok, payload } = await writeRequest<{ path?: string; kind?: string; message?: string }>({
        op: "duplicate",
        path: entrySource,
      });
      if (!ok || typeof payload.path !== "string") {
        showWriteError(payload.message || t("error.duplicateFailed"));
        return;
      }
      const entryPath = payload.path;
      const kind = payload.kind === "dir" ? "dir" : "file";
      markOwnChange(entryPath);
      if (kind === "dir") markOwnSubtreeChange(entryPath);
      const rel = treePathForServed(entryPath);
      const treePath = canonicalTree(rel, kind === "dir");
      const sourceBare = stripTrailingSlash(treeSourcePath);
      const sourceCanonical = canonicalTree(sourceBare, kind === "dir");
      const sourceEditable = editablePaths.has(canonicalTree(sourceBare, false));
      for (const path of remapEditableForDuplicate(editablePaths, sourceCanonical, treePath, kind === "dir", sourceEditable)) {
        editablePaths.add(path);
      }
      await refreshIgnoredForPaths([treePath]);
      revealTreePath(treePath);
      if (kind === "dir") {
        try {
          model.markDirectoryUnloaded(treePath);
        } catch {
          // older tree model: the copy still shows as a folder
        }
      }
      selectOnly(treePath, true);
      model.scrollToPath(treePath, { focus: false, offset: "nearest" });
    } catch {
      showWriteError(t("error.duplicateFailed"));
    } finally {
      duplicating = false;
    }
  }
  let lastRenaming: { path: string; isFolder: boolean } | null = null;
  let renameDraft: string | null = null;
  let renameActive = false;
  let renameInFlight = false;
  let renameQuery: string | null = null;
  const startRenaming = (path?: string): boolean => {
    renameDraft = null;
    return withSelectionGuard(() => model.startRenaming(path));
  };

  async function relocationRequest(
    op: "rename" | "move",
    entrySource: string,
    target: { name: string } | { to: string },
    replace: boolean,
  ): Promise<{ ok: true; path: string } | { ok: false; status: number; message: string }> {
    const { ok, status, payload } = await writeRequest<{ path?: string; message?: string }>({
      op,
      path: entrySource,
      ...target,
      replace,
    });
    if (ok && typeof payload.path === "string") return { ok: true, path: payload.path };
    return {
      ok: false,
      status,
      message: payload.message || t(op === "rename" ? "error.renameFailed" : "error.moveFailed"),
    };
  }
  const renameRequest = (entrySource: string, name: string, replace: boolean) =>
    relocationRequest("rename", entrySource, { name }, replace);
  const moveRequest = (entrySource: string, to: string, replace: boolean) =>
    relocationRequest("move", entrySource, { to }, replace);

  /** Mark every path a rename may echo on the change stream as this tab's own. */
  const markOwnRename = (
    newEntryPath: string,
    oldEntryPath: string,
    isFolder: boolean,
    newSelected: string | null,
  ): void => {
    markOwnChange(newEntryPath);
    markOwnChange(oldEntryPath);
    if (newSelected !== null) markOwnChange(joinRel(pageDir, newSelected));
    if (!isFolder) return;
    const prefix = canonicalTree(treePathForServed(newEntryPath), true);
    markOwnChange(servedPathForTree(prefix));
    for (const path of knownTreePaths) {
      if (path.startsWith(prefix)) markOwnChange(servedPathForTree(path));
    }
  };

  const setPathDisplay = (display: HTMLElement, value: string): void => {
    let prefix = "";
    let name = value;
    if (value !== "/") {
      const trailing = value.endsWith("/");
      const clean = trailing ? value.slice(0, -1) : value;
      const cut = clean.lastIndexOf("/");
      if (cut >= 0) {
        prefix = clean.slice(0, cut + 1);
        name = clean.slice(cut + 1) + (trailing ? "/" : "");
      }
    }
    const before = display.querySelector<HTMLElement>(".pane-dir-prefix");
    const after = display.querySelector<HTMLElement>(".pane-dir-name");
    if (before !== null && after !== null) {
      before.textContent = prefix;
      after.textContent = name;
    } else {
      display.textContent = value;
    }
    display.setAttribute("title", value);
  };

  const updatePaneMeta = (newSelected: string): void => {
    const base = nameOf(newSelected);
    const title = document.querySelector<HTMLElement>(".pane-title");
    const previousName = title?.textContent ?? "";
    if (title !== null) {
      title.textContent = base;
      title.title = newSelected;
    }
    // This fallback update has no server MIME: a rename that changes the
    // extension must drop the old Type and size rather than let View info
    // show it for the new name.
    if (title !== null && previousName !== base) {
      const extension = (name: string): string => {
        const cut = name.lastIndexOf(".");
        return cut <= 0 ? "" : name.slice(cut + 1).toLowerCase();
      };
      if (extension(previousName) !== extension(base)) {
        const meta = document.querySelector<HTMLElement>(".pane-meta");
        if (meta !== null) meta.textContent = "";
      }
    }
    const meta = document.querySelector<HTMLElement>(".pane-meta");
    const pathRow = document.querySelector<HTMLElement>(".pane-path");
    if (pathRow !== null) {
      const relative = joinRel(pageDir, newSelected);
      const rootPath = data.rootPath;
      const absolute =
        rootPath === "" || rootPath === "/"
          ? rootPath + relative
          : rootPath.replace(/\/+$/, "") + "/" + relative;
      pathRow.dataset.relative = relative;
      pathRow.dataset.absolute = absolute;
      pathRow.dataset.infoName = base;
      if (meta !== null) pathRow.dataset.infoMeta = meta.textContent ?? "";
      const display = pathRow.querySelector<HTMLElement>(".pane-dir");
      if (display !== null) {
        setPathDisplay(display, relative);
        const cut = relative.lastIndexOf("/");
        const parent = cut === -1 ? "" : relative.slice(0, cut);
        display.setAttribute("href", dirUrl(parent));
      }
    }
    const encoded = encodeRelPath(newSelected);
    for (const media of document.querySelectorAll<HTMLImageElement | HTMLMediaElement | HTMLIFrameElement>(
      "figure.svg img, .native-image img, .native-media video, .native-media audio, iframe.native-frame",
    )) {
      media.setAttribute("src", encoded);
      if (media instanceof HTMLImageElement) media.alt = base;
    }
    if (title !== null) document.title = base + " · " + data.name;
  };

  async function refreshPaneFromUrl(url: string): Promise<boolean> {
    try {
      const response = await fetch(url, { credentials: "same-origin" });
      if (!response.ok) return false;
      const html = await response.text();
      const doc = new DOMParser().parseFromString(html, "text/html");
      const nextBar = doc.querySelector<HTMLElement>("header.browser-bar");
      const currentBar = document.querySelector<HTMLElement>("header.browser-bar");
      if (nextBar !== null) {
        const importedBar = document.importNode(nextBar, true);
        if (currentBar !== null) currentBar.replaceWith(importedBar);
        else document.querySelector("main")?.before(importedBar);
        document.body.style.removeProperty("--bar-h");
      }
      const nextPane = doc.querySelector<HTMLElement>("section.pane");
      const currentPane = document.querySelector<HTMLElement>("section.pane");
      if (nextPane === null || currentPane === null) return false;
      // The server decides whether this page is an iframe layout; keep the
      // pinned-tree class the client owns when adopting it.
      const pinned = document.body.classList.contains("tree-pinned");
      document.body.className = doc.body.className;
      document.body.classList.toggle("tree-pinned", pinned);
      const imported = document.importNode(nextPane, true);
      currentPane.replaceWith(imported);
      document.title = doc.title;
      for (const script of [...imported.querySelectorAll("script")]) {
        const clone = document.createElement("script");
        for (const attr of script.attributes) clone.setAttribute(attr.name, attr.value);
        clone.textContent = script.textContent;
        script.replaceWith(clone);
      }
      return true;
    } catch {
      return false;
    }
  }

  async function syncPaneAfterPathChange(newSelected: string): Promise<void> {
    if (editor !== null) {
      editor.treePath = newSelected;
      editor.entryPath = servedPathForTree(newSelected);
      setEditorHook(encodeRelPath(editor.entryPath), editor.onExternalChange);
      updatePaneMeta(newSelected);
      return;
    }
    const refreshed = await refreshPaneFromUrl(urlFor(newSelected));
    if (!refreshed) updatePaneMeta(newSelected);
  }

  const confirmReplace = (destinationPublic: string): Promise<boolean> => {
    const name = nameOf(destinationPublic);
    return askConfirm({
      title: t("confirm.replaceTitle", { name }),
      description: t("confirm.replaceDescription", { path: destinationPublic }),
      confirmLabel: t("confirm.replace"),
    });
  };

  const expandTreeFolder = (treeTrail: string): void => {
    if (treeTrail === "") return;
    const trail = treeTrail.endsWith("/") ? treeTrail : treeTrail + "/";
    if (!knownTreePaths.has(trail)) {
      knownTreePaths.add(trail);
      if (model.getItem(trail) === null) {
        try {
          model.add(trail);
        } catch {
          // an ancestor that already exists is fine
        }
      }
    }
    const item = model.getItem(trail);
    if (item !== null && "expand" in item && !item.isExpanded()) item.expand();
    if (!expanded.has(trail)) {
      expanded.add(trail);
      remember(storageKey, [...expanded]);
    }
  };
  const expandTreeAncestors = (treePath: string): void => {
    const parts = treePath.split("/").filter(Boolean);
    for (let index = 1; index < parts.length; index++) {
      expandTreeFolder(parts.slice(0, index).join("/") + "/");
    }
  };
  const applyTreeRelocation = async (options: {
    sourcePublic: string;
    destinationPublic: string;
    isFolder: boolean;
    modelAtSource: boolean;
    replacedTarget: boolean;
    newEntryPath: string;
    revealDestination?: boolean;
    selectMoved?: boolean;
  }): Promise<void> => {
    const {
      sourcePublic,
      destinationPublic,
      isFolder,
      modelAtSource,
      replacedTarget,
      newEntryPath,
      revealDestination = false,
      selectMoved = false,
    } = options;
    const sourceCanonical = canonicalTree(sourcePublic, isFolder);
    const destinationCanonical = canonicalTree(destinationPublic, isFolder);
    if (revealDestination) expandTreeAncestors(destinationCanonical);
    if (replacedTarget) {
      knownTreePaths.delete(destinationCanonical);
      editablePaths.delete(destinationCanonical);
      ignoredPaths.delete(destinationCanonical);
      if (destinationCanonical !== sourceCanonical && model.getItem(destinationCanonical) !== null) {
        withSelectionGuard(() => model.remove(destinationCanonical));
      }
    }
    const movedFrom = [...knownTreePaths].filter(
      (path) => path === sourceCanonical || (isFolder && path.startsWith(sourceCanonical)),
    );
    const nextKnown = new Set<string>();
    for (const path of knownTreePaths) {
      nextKnown.add(remapTreePath(path, sourceCanonical, destinationCanonical, isFolder));
    }
    knownTreePaths.clear();
    for (const path of nextKnown) knownTreePaths.add(path);
    const nextIgnoredPaths = new Set<string>();
    for (const path of ignoredPaths) {
      nextIgnoredPaths.add(remapTreePath(path, sourceCanonical, destinationCanonical, isFolder));
    }
    ignoredPaths.clear();
    for (const path of nextIgnoredPaths) ignoredPaths.add(path);
    const nextEditable = new Set<string>();
    for (const path of editablePaths) {
      nextEditable.add(remapTreePath(path, sourceCanonical, destinationCanonical, isFolder));
    }
    editablePaths.clear();
    for (const path of nextEditable) editablePaths.add(path);
    const nextExpanded = new Set<string>();
    let expandedChanged = false;
    for (const path of expanded) {
      const mapped = remapTreePath(path, sourceCanonical, destinationCanonical, isFolder);
      if (mapped !== path) expandedChanged = true;
      nextExpanded.add(mapped);
    }
    if (expandedChanged) {
      expanded.clear();
      for (const path of nextExpanded) expanded.add(path);
      remember(storageKey, [...expanded]);
    }
    const movedTo = movedFrom.map((path) =>
      remapTreePath(path, sourceCanonical, destinationCanonical, isFolder),
    );
    await refreshIgnoredForPaths([...movedTo, destinationCanonical]);
    if (modelAtSource) {
      withSelectionGuard(() => {
        try {
          model.move(sourceCanonical, destinationCanonical);
        } catch {
          try {
            model.resetPaths([...knownTreePaths], { initialExpandedPaths: [...expanded] });
          } catch {
            // the next load will read the server's state again
          }
        }
      });
    }
    const oldSelected = data.selected;
    const newSelected = remapSelectedPath(oldSelected, sourcePublic, destinationPublic, isFolder);
    let selectedTreePath: string | null = null;
    if (newSelected !== null) {
      data.selected = newSelected;
      selectedTreePath = canonicalTree(newSelected, false);
      selectOnly(selectedTreePath);
      history.replaceState(null, "", urlFor(newSelected));
      await syncPaneAfterPathChange(newSelected);
    } else if (selectMoved) {
      selectedTreePath = destinationCanonical;
      selectOnly(selectedTreePath);
    }
    if (revealDestination && selectedTreePath !== null) expandTreeAncestors(selectedTreePath);
    if (selectedTreePath !== null) model.scrollToPath(selectedTreePath, { focus: false, offset: "nearest" });
    markOwnRename(newEntryPath, joinRel(pageDir, sourcePublic), isFolder, newSelected);
    clearWriteError();
  };

  async function handleLibraryRename(event: FileTreeRenameEvent): Promise<void> {
    const sourcePublic = event.sourcePath;
    const destinationPublic = event.destinationPath;
    const isFolder = event.isFolder;
    const sourceCanonical = canonicalTree(sourcePublic, isFolder);
    const destinationCanonical = canonicalTree(destinationPublic, isFolder);
    const entrySource = joinRel(pageDir, sourcePublic);
    const name = nameOf(destinationPublic);
    clearWriteError();
    const result = await renameRequest(entrySource, name, false);
    if (result.ok) {
      await applyTreeRelocation({
        sourcePublic,
        destinationPublic,
        isFolder,
        modelAtSource: false,
        replacedTarget: false,
        newEntryPath: result.path,
      });
      finishPendingCreateEdit(destinationPublic);
      return;
    }
    // The tree moved the row optimistically; put it back before reporting the
    // refusal so a failed rename never leaves the local tree changed.
    if (sourceCanonical !== destinationCanonical) {
      withSelectionGuard(() => {
        try {
          model.move(destinationCanonical, sourceCanonical);
        } catch {
          // the next load will read the server's state again
        }
      });
    }
    if (result.status === 409 && !isFolder) {
      if (!(await confirmReplace(destinationPublic))) {
        finishPendingCreateEdit(sourcePublic);
        return;
      }
      const retry = await renameRequest(entrySource, name, true);
      if (retry.ok) {
        await applyTreeRelocation({
          sourcePublic,
          destinationPublic,
          isFolder,
          modelAtSource: true,
          replacedTarget: true,
          newEntryPath: retry.path,
        });
        finishPendingCreateEdit(destinationPublic);
        return;
      }
      showWriteError(retry.message);
      finishPendingCreateEdit(sourcePublic);
      return;
    }
    showWriteError(result.message);
    finishPendingCreateEdit(sourcePublic);
  }

  async function handleRenameError(message: string): Promise<void> {
    const info = lastRenaming;
    const draft = renameDraft?.trim() ?? "";
    if (info !== null && !info.isFolder && draft !== "" && !/[\\/]/.test(draft)) {
      const parent = info.path.slice(0, info.path.lastIndexOf("/") + 1);
      const targetPublic = parent + draft;
      if (model.getItem(targetPublic) !== null) {
        clearWriteError();
        if (!(await confirmReplace(targetPublic))) {
          finishPendingCreateEdit(info.path);
          return;
        }
        const retry = await renameRequest(joinRel(pageDir, info.path), draft, true);
        if (retry.ok) {
          await applyTreeRelocation({
            sourcePublic: info.path,
            destinationPublic: targetPublic,
            isFolder: false,
            modelAtSource: true,
            replacedTarget: true,
            newEntryPath: retry.path,
          });
          finishPendingCreateEdit(targetPublic);
        } else {
          showWriteError(retry.message);
          finishPendingCreateEdit(info.path);
        }
        return;
      }
    }
    showWriteError(message);
    finishPendingCreateEdit();
  }

  interface DeletePayload {
    ok?: boolean;
    path?: string;
    kind?: string;
    name?: string;
    files?: number;
    folders?: number;
    reason?: string;
    message?: string;
  }

  async function deletePreview(
    entrySource: string,
  ): Promise<
    | { ok: true; kind: "file" | "dir"; files: number; folders: number; name: string }
    | { ok: false; message: string }
  > {
    const { ok, payload } = await writeRequest<DeletePayload>({ op: "delete", path: entrySource, dryRun: true });
    if (
      ok &&
      (payload.kind === "file" || payload.kind === "dir") &&
      typeof payload.files === "number" &&
      typeof payload.folders === "number" &&
      typeof payload.name === "string"
    ) {
      return { ok: true, kind: payload.kind, files: payload.files, folders: payload.folders, name: payload.name };
    }
    return { ok: false, message: payload.message || t("error.deleteFailed") };
  }

  async function deleteRequest(
    entrySource: string,
    recursive: boolean,
  ): Promise<
    | { ok: true; path: string; kind: "file" | "dir"; name: string }
    | { ok: false; status: number; reason: string | null; message: string }
  > {
    const body: Record<string, unknown> = { op: "delete", path: entrySource };
    if (recursive) body.recursive = true;
    const { ok, status, payload } = await writeRequest<DeletePayload>(body);
    if (
      ok &&
      typeof payload.path === "string" &&
      (payload.kind === "file" || payload.kind === "dir") &&
      typeof payload.name === "string"
    ) {
      return { ok: true, path: payload.path, kind: payload.kind, name: payload.name };
    }
    return {
      ok: false,
      status,
      reason: typeof payload.reason === "string" ? payload.reason : null,
      message: payload.message || t("error.deleteFailed"),
    };
  }

  /** Replace the open file's pane with a quiet "deleted" state and go to its folder. */
  const showDeletedPane = (deletedPublic: string): void => {
    data.selected = null;
    const cut = deletedPublic.lastIndexOf("/");
    const parent = cut === -1 ? "" : deletedPublic.slice(0, cut);
    history.replaceState(null, "", dirUrl(parent));
    document.title = data.name;
    document.querySelector("header.browser-bar")?.remove();
    document.body.style.setProperty("--bar-h", "0px");
    const pane = document.querySelector<HTMLElement>("section.pane");
    if (pane === null) return;
    pane.classList.remove("frame");
    pane.removeAttribute("aria-labelledby");
    pane.setAttribute("aria-label", t("pane.deletedTitle"));
    pane.replaceChildren();
    const wrap = document.createElement("div");
    wrap.className = "pane-empty pane-deleted";
    wrap.setAttribute("role", "status");
    const title = document.createElement("h1");
    title.textContent = t("pane.deletedTitle");
    const detail = document.createElement("p");
    detail.textContent = t("pane.deletedDetail", { name: nameOf(deletedPublic) });
    const hint = document.createElement("p");
    hint.className = "hint";
    const link = document.createElement("a");
    link.href = data.query === null || data.query.trim() === "" ? "?" : "?q=" + encodeURIComponent(data.query);
    link.textContent = t("pane.showFolder");
    hint.append(link, document.createTextNode(t("pane.deletedHintTail")));
    wrap.append(title, detail, hint);
    pane.append(wrap);
  };

  const applyLocalDelete = (publicPath: string, entryPath: string, isFolder: boolean): void => {
    const canonicalSource = canonicalTree(publicPath, isFolder);
    markOwnChange(entryPath);
    if (isFolder) {
      const prefix = publicPath + "/";
      for (const path of knownTreePaths) {
        if (path === canonicalSource || path.startsWith(prefix)) {
          markOwnChange(joinRel(pageDir, path));
        }
      }
    }
    const selected = data.selected;
    const selectedDeleted =
      selected !== null &&
      (selected === publicPath || (isFolder && selected.startsWith(publicPath + "/")));
    if (selectedDeleted && selected !== null) {
      markOwnChange(joinRel(pageDir, selected));
    }
    for (const path of [...knownTreePaths]) {
      if (path === canonicalSource || (isFolder && path.startsWith(publicPath + "/"))) {
        knownTreePaths.delete(path);
        ignoredPaths.delete(path);
        expanded.delete(path);
      }
    }
    if (isFolder) {
      const prefix = publicPath + "/";
      for (const path of [...expanded]) {
        if (path === canonicalSource || path.startsWith(prefix)) expanded.delete(path);
      }
      remember(storageKey, [...expanded]);
    }
    withSelectionGuard(() => {
      try {
        if (model.getItem(canonicalSource) !== null) model.remove(canonicalSource, { recursive: true });
      } catch {
        // the next load reads the server's state again
      }
    });
    if (selectedDeleted && selected !== null) showDeletedPane(selected);
    clearWriteError();
  };

  let deleting = false;
  async function deleteAt(treePath: string): Promise<void> {
    if (deleting) return;
    deleting = true;
    clearWriteError();
    try {
      const isFolder = treePath.endsWith("/");
      const publicPath = treePath.replace(/\/+$/, "");
      const entrySource = joinRel(pageDir, publicPath);
      if (entrySource === "") {
        showWriteError(t("write.servedRootDelete"));
        return;
      }
      const preview = await deletePreview(entrySource);
      if (!preview.ok) {
        showWriteError(preview.message);
        return;
      }
      const name = nameOf(publicPath);
      const nonEmpty = preview.kind === "dir" && preview.files + preview.folders > 0;
      if (nonEmpty) {
        const scope = t("delete.joinScope", {
          first: t("pane.fileCount", { count: preview.files }),
          second: t("pane.folderCount", { count: preview.folders }),
        });
        const first = await askConfirm({
          title: t("delete.title", { name }),
          description: t("delete.nonEmptyDescription", { scope }),
          confirmLabel: t("confirm.continue"),
        });
        if (!first) return;
        const second = await askConfirm({
          title: t("delete.titleContents", { name }),
          description: t("delete.contentsDescription", { scope }),
          confirmLabel: t("tree.action.delete"),
        });
        if (!second) return;
      } else {
        const confirmed = await askConfirm({
          title: t("delete.title", { name }),
          description: t("delete.itemDescription", { path: publicPath }),
          confirmLabel: t("tree.action.delete"),
        });
        if (!confirmed) return;
      }
      const result = await deleteRequest(entrySource, nonEmpty);
      if (!result.ok) {
        showWriteError(result.message);
        return;
      }
      applyLocalDelete(publicPath, result.path, isFolder);
    } finally {
      deleting = false;
    }
  }

  const pageRelative = (entryPath: string): string | null => relativeToPage(entryPath, pageDir);
  const treeParentDir = (treePath: string): string => {
    const bare = stripTrailingSlash(treePath);
    const cut = bare.lastIndexOf("/");
    return cut === -1 ? "" : bare.slice(0, cut);
  };
  const rollbackTreeMove = (sourceCanonical: string, destinationCanonical: string): void => {
    if (sourceCanonical === destinationCanonical) return;
    withSelectionGuard(() => {
      try {
        model.move(destinationCanonical, sourceCanonical);
      } catch {
        // the next load will read the server's state again
      }
    });
  };
  const navigateToEntryInPlace = (entryPath: string): void => {
    const url = new URL("/" + data.entry + "/" + segment(entryPath), window.location.origin);
    const query = new URL(window.location.href).searchParams.get("q");
    url.search = query === null || query === "" ? "" : "?q=" + encodeURIComponent(query);
    history.replaceState(null, "", url.toString());
    void refreshPaneFromUrl(url.toString());
  };
  const applyMoveOutsidePage = (
    sourcePublic: string,
    sourceEntry: string,
    destinationEntry: string,
    isFolder: boolean,
  ): void => {
    markOwnChange(sourceEntry);
    markOwnChange(destinationEntry);
    const oldSelected = data.selected;
    let newSelectedEntry: string | null = null;
    if (oldSelected !== null) {
      if (oldSelected === sourcePublic) newSelectedEntry = destinationEntry;
      else if (isFolder && oldSelected.startsWith(sourcePublic + "/")) {
        newSelectedEntry = destinationEntry + "/" + oldSelected.slice(sourcePublic.length + 1);
      }
    }
    const sourceCanonical = canonicalTree(sourcePublic, isFolder);
    const affected = [...knownTreePaths].filter((path) => path === sourceCanonical || path.startsWith(sourceCanonical));
    for (const path of affected) {
      knownTreePaths.delete(path);
      ignoredPaths.delete(path);
    }
    withSelectionGuard(() => {
      try {
        model.remove(sourceCanonical, isFolder ? { recursive: true } : undefined);
      } catch {
        // the next load will read the server's state again
      }
    });
    let expandedChanged = false;
    for (const path of affected) {
      if (expanded.delete(path)) expandedChanged = true;
    }
    if (expandedChanged) remember(storageKey, [...expanded]);
    if (newSelectedEntry !== null) {
      markOwnChange(newSelectedEntry);
      data.selected = null;
      navigateToEntryInPlace(newSelectedEntry);
    }
    clearWriteError();
  };

  async function submitMove(
    sourcePublic: string,
    isFolder: boolean,
    targetEntryDir: string,
    modelState: "destination" | "source",
  ): Promise<void> {
    const sourceName = nameOf(sourcePublic);
    const sourceEntry = joinRel(pageDir, sourcePublic);
    const destinationEntry = joinRel(targetEntryDir, sourceName);
    const destinationPublic = pageRelative(destinationEntry);
    const sourceCanonical = canonicalTree(sourcePublic, isFolder);
    const destinationCanonical = destinationPublic === null ? null : canonicalTree(destinationPublic, isFolder);
    const rollback = (): void => {
      if (modelState === "destination" && destinationCanonical !== null) {
        rollbackTreeMove(sourceCanonical, destinationCanonical);
      }
    };
    const applySuccess = async (
      newEntryPath: string,
      replacedTarget: boolean,
      modelAtSource: boolean,
    ): Promise<void> => {
      if (destinationPublic !== null && destinationCanonical !== null) {
        await applyTreeRelocation({
          sourcePublic,
          destinationPublic,
          isFolder,
          modelAtSource,
          replacedTarget,
          newEntryPath,
          revealDestination: true,
          selectMoved: true,
        });
      } else {
        applyMoveOutsidePage(sourcePublic, sourceEntry, newEntryPath, isFolder);
        clearWriteError();
      }
    };
    clearWriteError();
    showWriteBusy(t("write.moving", { name: sourceName }));
    const first = await moveRequest(sourceEntry, targetEntryDir, false);
    if (first.ok) {
      const replacedTarget =
        modelState === "source" && destinationCanonical !== null && model.getItem(destinationCanonical) !== null;
      await applySuccess(first.path, replacedTarget, modelState === "source");
      return;
    }
    if (first.status === 409 && !isFolder) {
      rollback();
      clearWriteError();
      const label = destinationPublic ?? destinationEntry;
      if (!(await confirmReplace(label))) return;
      showWriteBusy(t("write.moving", { name: sourceName }));
      const retry = await moveRequest(sourceEntry, targetEntryDir, true);
      if (retry.ok) {
        const replacedTarget = destinationCanonical !== null && model.getItem(destinationCanonical) !== null;
        await applySuccess(retry.path, replacedTarget, true);
        return;
      }
      rollback();
      showWriteError(retry.message);
      return;
    }
    rollback();
    showWriteError(first.message);
  }

  async function openMoveDialog(item: ContextMenuItem): Promise<void> {
    const isFolder = item.kind === "directory";
    const sourcePublic = stripTrailingSlash(item.path);
    const sourceEntry = joinRel(pageDir, sourcePublic);
    const currentParent = sourceEntry.includes("/") ? sourceEntry.slice(0, sourceEntry.lastIndexOf("/")) : "";
    clearWriteError();
    const target = await askMove({
      entry: data.entry,
      source: sourceEntry,
      name: nameOf(sourcePublic),
      isFolder,
      currentParent,
    });
    if (target === null) return;
    const targetDir = stripTrailingSlash(target);
    if (targetDir === currentParent) return;
    await submitMove(sourcePublic, isFolder, targetDir, "source");
  }

  interface DropInfo {
    sourcePublic: string;
    sourceEntry: string;
    isFolder: boolean;
    targetEntryDir: string;
  }
  const dropInfo = (event: FileTreeDropContext | FileTreeDropResult): DropInfo | null => {
    if (event.draggedPaths.length !== 1) return null;
    const dragged = event.draggedPaths[0]!;
    const isFolder = dragged.endsWith("/");
    const sourcePublic = stripTrailingSlash(dragged);
    const targetTreeDir = event.target.kind === "root" ? "" : stripTrailingSlash(event.target.directoryPath ?? "");
    return {
      sourcePublic,
      sourceEntry: joinRel(pageDir, sourcePublic),
      isFolder,
      targetEntryDir: joinRel(pageDir, targetTreeDir),
    };
  };
  async function handleDropComplete(event: FileTreeDropResult): Promise<void> {
    const info = dropInfo(event);
    if (info === null) {
      showWriteError(t("tree.moveOneItem"));
      return;
    }
    await submitMove(info.sourcePublic, info.isFolder, info.targetEntryDir, "destination");
  }
  async function handleDropError(message: string, event: FileTreeDropContext): Promise<void> {
    const info = dropInfo(event);
    if (info === null) {
      showWriteError(message);
      return;
    }
    await submitMove(info.sourcePublic, info.isFolder, info.targetEntryDir, "source");
  }

  interface EditorState {
    treePath: string;
    entryPath: string;
    section: HTMLElement;
    root: HTMLElement;
    textarea: HTMLTextAreaElement;
    notice: HTMLParagraphElement;
    conflict: HTMLElement;
    conflictText: HTMLElement;
    stateLabel: HTMLElement;
    editButton: HTMLButtonElement | null;
    editButtonDisplay: string;
    baseline: EditBaseline;
    loadedContent: string;
    saving: boolean;
    onExternalChange: () => void;
  }
  const createActions = (parentEntryRel: string): TreeMenuSection[] => [
    {
      actions: [
        { id: "new-file", label: t("shelf.newFile"), run: () => void createAt(parentEntryRel, "file") },
        { id: "new-folder", label: t("shelf.newFolder"), run: () => void createAt(parentEntryRel, "dir") },
      ],
    },
  ];
  let activeRowMenu: { handle: OpenTreeMenuHandle; context: ContextMenuOpenContext; closed: boolean } | null = null;
  const closeActiveRowMenu = (): void => {
    const active = activeRowMenu;
    if (active === null) return;
    activeRowMenu = null;
    active.closed = true;
    active.handle.close();
  };
  function renderRowMenu(item: ContextMenuItem, context: ContextMenuOpenContext): HTMLElement {
    if (activeRowMenu !== null) {
      const previous = activeRowMenu;
      activeRowMenu = null;
      previous.closed = true;
      previous.handle.close();
      previous.context.close({ restoreFocus: false });
    }
    const holder = document.createElement("div");
    holder.dataset.fileTreeContextMenuRoot = "true";
    const sections: TreeMenuSection[] = [];
    if (item.kind === "file" && data.writable === true && editablePaths.has(item.path)) {
      sections.push({
        actions: [
          {
            id: "edit",
            label: t("tree.action.edit"),
            restoreFocus: false,
            run: () => {
              void startEditFromMenu(item.path);
            },
          },
        ],
      });
    }
    sections.push({
      actions: [
        {
          id: "rename",
          label: t("tree.action.rename"),
          restoreFocus: false,
          run: () => {
            startRenaming(item.path);
          },
        },
        { id: "move-to", label: t("tree.action.moveTo"), run: () => void openMoveDialog(item) },
        { id: "duplicate", label: t("tree.action.duplicate"), run: () => void duplicateAt(item.path) },
        { id: "delete", label: t("tree.action.delete"), destructive: true, run: () => void deleteAt(item.path) },
      ],
    });
    sections.push(...createActions(parentFor(item)));
    const entry: { handle: OpenTreeMenuHandle; context: ContextMenuOpenContext; closed: boolean } = {
      handle: { close: () => {} },
      context,
      closed: false,
    };
    entry.handle = openTreeMenu({
      sections,
      anchor: { x: context.anchorRect.left, y: context.anchorRect.bottom + 2 },
      label: t("tree.rowActions"),
      onClose: (action) => {
        if (entry.closed) return;
        entry.closed = true;
        if (activeRowMenu === entry) activeRowMenu = null;
        context.close({ restoreFocus: action?.restoreFocus !== false });
      },
    });
    activeRowMenu = entry;
    return holder;
  }

  let editor: EditorState | null = null;
  let allowUnload = false;
  const isEditorDirty = (): boolean => editor !== null && editor.textarea.value !== editor.loadedContent;
  const confirmDiscard = (): Promise<boolean> => {
    if (!isEditorDirty()) return Promise.resolve(true);
    return askConfirm({
      title: t("confirm.discardTitle"),
      description: t("confirm.discardDescription"),
      confirmLabel: t("confirm.discard"),
      cancelLabel: t("confirm.keepEditing"),
    });
  };
  const setEditorHook = (encodedPath: string | null, handler?: () => void): void => {
    const bridge = window as unknown as { __openxEditor?: { path: string; onExternalChange?: () => void } };
    if (encodedPath === null) delete bridge.__openxEditor;
    else bridge.__openxEditor = { path: encodedPath, onExternalChange: handler };
  };
  const showPaneEditError = (message: string): void => {
    const section = document.querySelector<HTMLElement>("section.pane");
    if (section === null) return;
    let note = section.querySelector<HTMLElement>("p.pane-edit-note.pane-edit-error");
    if (note === null) {
      note = document.createElement("p");
      note.className = "pane-edit-note pane-edit-error";
      note.setAttribute("role", "alert");
      section.prepend(note);
    }
    note.textContent = message;
  };
  const clearPaneEditError = (): void => {
    document.querySelector<HTMLElement>("section.pane p.pane-edit-note.pane-edit-error")?.remove();
  };
  const showEditorMessage = (state: EditorState, message: string, kind: "notice" | "error" = "notice"): void => {
    state.notice.textContent = message;
    state.notice.dataset.kind = kind;
    state.notice.hidden = false;
  };
  const clearEditorMessage = (state: EditorState): void => {
    state.notice.textContent = "";
    state.notice.hidden = true;
    delete state.notice.dataset.kind;
  };
  const restoreTreeSelection = (): void => {
    if (data.selected !== null) selectOnly(data.selected);
  };
  async function editRequest(
    entryPath: string,
    body: Record<string, unknown>,
  ): Promise<{ status: number; payload: EditPayload }> {
    const { status, payload } = await writeRequest<EditPayload>({ ...body, path: entryPath });
    return {
      status,
      payload: status === 0 ? { message: t("error.cannotReach") } : payload,
    };
  }
  async function fetchEditable(
    entryPath: string,
  ): Promise<{ ok: true; content: string; baseline: EditBaseline } | { ok: false; message: string }> {
    const { status, payload } = await editRequest(entryPath, { op: "edit-load" });
    if (status === 200 && payload.ok === true && typeof payload.content === "string" && isEditBaseline(payload.baseline)) {
      return { ok: true, content: payload.content, baseline: payload.baseline };
    }
    return {
      ok: false,
      message:
        payload.message ||
        (status === 403 ? t("error.readOnlyEntry") : t("error.openForEdit")),
    };
  }
  function exitEditor(reload: boolean): void {
    const state = editor;
    if (state === null) return;
    editor = null;
    state.root.remove();
    state.section.classList.remove("pane-editor-open");
    if (state.editButton !== null) state.editButton.style.display = state.editButtonDisplay;
    setEditorHook(null);
    if (reload) window.location.reload();
  }
  async function reloadEditorFromDisk(state: EditorState): Promise<void> {
    const loaded = await fetchEditable(state.entryPath);
    if (editor !== state) return;
    if (!loaded.ok) {
      state.conflictText.textContent = loaded.message;
      state.conflict.hidden = false;
      return;
    }
    state.textarea.value = loaded.content;
    state.loadedContent = loaded.content;
    state.baseline = loaded.baseline;
    state.conflict.hidden = true;
    state.conflictText.textContent = "";
    clearEditorMessage(state);
    state.stateLabel.textContent = t("editor.editing");
    state.textarea.focus();
  }
  async function saveEditor(state: EditorState): Promise<void> {
    if (state.saving || editor !== state) return;
    state.saving = true;
    state.conflict.hidden = true;
    clearEditorMessage(state);
    const content = state.textarea.value;
    markOwnChange(state.entryPath);
    try {
      const { status, payload } = await editRequest(state.entryPath, {
        op: "edit-save",
        content,
        baseline: state.baseline,
      });
      if (editor !== state) return;
      if (status === 409) {
        clearOwnChange(state.entryPath);
        state.conflictText.textContent = payload.message || t("error.saveConflict");
        state.conflict.hidden = false;
        return;
      }
      if (status === 200 && payload.ok === true && isEditBaseline(payload.baseline)) {
        state.baseline = payload.baseline;
        state.loadedContent = content;
        exitEditor(true);
        return;
      }
      clearOwnChange(state.entryPath);
      showEditorMessage(state, payload.message || t("error.saveFailed"), "error");
    } catch {
      clearOwnChange(state.entryPath);
      if (editor === state) showEditorMessage(state, t("error.saveFailed"), "error");
    } finally {
      if (editor === state) state.saving = false;
    }
  }
  async function overwriteEditor(state: EditorState): Promise<void> {
    const { status, payload } = await editRequest(state.entryPath, { op: "edit-load" });
    if (editor !== state) return;
    if (status === 200 && payload.ok === true && isEditBaseline(payload.baseline)) {
      state.baseline = payload.baseline;
      state.conflict.hidden = true;
      state.conflictText.textContent = "";
      await saveEditor(state);
      return;
    }
    state.conflictText.textContent = payload.message || t("error.reloadFailed");
    state.conflict.hidden = false;
  }
  async function startEdit(): Promise<void> {
    if (data.writable !== true || data.selected === null) return;
    if (editor !== null && editor.treePath === data.selected) {
      editor.textarea.focus();
      return;
    }
    if (isEditorDirty()) {
      if (!(await confirmDiscard())) return;
    }
    const treePath = data.selected;
    const entryPath = servedPathForTree(treePath);
    clearPaneEditError();
    const loaded = await fetchEditable(entryPath);
    if (!loaded.ok) {
      showPaneEditError(loaded.message);
      return;
    }
    if (editor !== null) exitEditor(false);
    const section = document.querySelector<HTMLElement>("section.pane");
    if (section === null) return;
    const editButton = document.querySelector<HTMLButtonElement>(".browser-bar button.edit");
    const editButtonDisplay = editButton?.style.display ?? "";
    const root = document.createElement("div");
    root.className = "pane-editor";
    const bar = document.createElement("div");
    bar.className = "editor-bar";
    const stateLabel = document.createElement("span");
    stateLabel.className = "editor-state";
    stateLabel.textContent = t("editor.editing");
    const saveButton = document.createElement("button");
    saveButton.type = "button";
    saveButton.className = "editor-save";
    saveButton.textContent = t("editor.save");
    const cancelButton = document.createElement("button");
    cancelButton.type = "button";
    cancelButton.className = "editor-cancel";
    cancelButton.textContent = t("common.cancel");
    bar.append(stateLabel, saveButton, cancelButton);
    const notice = document.createElement("p");
    notice.className = "editor-notice";
    notice.setAttribute("role", "status");
    notice.hidden = true;
    const conflict = document.createElement("div");
    conflict.className = "editor-conflict";
    conflict.setAttribute("role", "alert");
    conflict.hidden = true;
    const conflictText = document.createElement("span");
    const reloadButton = document.createElement("button");
    reloadButton.type = "button";
    reloadButton.className = "editor-reload";
    reloadButton.textContent = t("editor.reload");
    const overwriteButton = document.createElement("button");
    overwriteButton.type = "button";
    overwriteButton.className = "editor-overwrite";
    overwriteButton.textContent = t("editor.overwrite");
    conflict.append(conflictText, reloadButton, overwriteButton);
    const textarea = document.createElement("textarea");
    textarea.className = "editor-text";
    textarea.value = loaded.content;
    textarea.setAttribute("aria-label", t("editor.fileContents"));
    textarea.setAttribute("spellcheck", "false");
    textarea.setAttribute("autocapitalize", "off");
    textarea.setAttribute("autocomplete", "off");
    textarea.setAttribute("autocorrect", "off");
    textarea.wrap = "off";
    root.append(bar, notice, conflict, textarea);
    section.prepend(root);
    section.classList.add("pane-editor-open");
    if (editButton !== null) editButton.style.display = "none";
    const onExternalChange = (): void => {
      if (editor !== state) return;
      showEditorMessage(state, t("editor.changedOnDisk"), "notice");
    };
    const state: EditorState = {
      treePath,
      entryPath,
      section,
      root,
      textarea,
      notice,
      conflict,
      conflictText,
      stateLabel,
      editButton,
      editButtonDisplay,
      baseline: loaded.baseline,
      loadedContent: loaded.content,
      saving: false,
      onExternalChange,
    };
    editor = state;
    setEditorHook(encodeRelPath(entryPath), onExternalChange);
    textarea.addEventListener("input", () => {
      stateLabel.textContent = isEditorDirty() ? t("editor.editingUnsaved") : t("editor.editing");
    });
    saveButton.addEventListener("click", () => {
      void saveEditor(state);
    });
    cancelButton.addEventListener("click", () => {
      if (isEditorDirty()) {
        void confirmDiscard().then((ok) => {
          if (ok && editor === state) exitEditor(false);
        });
        return;
      }
      exitEditor(false);
    });
    reloadButton.addEventListener("click", () => {
      void reloadEditorFromDisk(state);
    });
    overwriteButton.addEventListener("click", () => {
      void askConfirm({
        title: t("confirm.overwriteTitle"),
        description: t("confirm.overwriteDescription"),
        confirmLabel: t("confirm.overwrite"),
        cancelLabel: t("common.cancel"),
      }).then((ok) => {
        if (ok && editor === state) void overwriteEditor(state);
      });
    });
    textarea.focus();
    textarea.setSelectionRange(0, 0);
  }
  async function startEditFromMenu(treePath: string): Promise<void> {
    if (treePath === data.selected) {
      await startEdit();
      return;
    }
    if (!(await confirmDiscard())) return;
    try {
      sessionStorage.setItem(EDIT_PENDING_KEY, treePath);
    } catch {
      // without storage the file still opens, just not in edit mode
    }
    allowUnload = true;
    window.location.assign(urlFor(treePath));
  }

  async function openTreeFileForEdit(treePath: string): Promise<void> {
    if (data.writable !== true) return;
    if (isEditorDirty()) {
      if (!(await confirmDiscard())) return;
    }
    if (editor !== null) exitEditor(false);
    data.selected = treePath;
    history.replaceState(null, "", urlFor(treePath));
    const refreshed = await refreshPaneFromUrl(urlFor(treePath));
    if (!refreshed) updatePaneMeta(treePath);
    await startEdit();
  }
  function finishPendingCreateEdit(target?: string): void {
    const pending = pendingCreateEdit;
    if (pending === null) return;
    pendingCreateEdit = null;
    void openTreeFileForEdit(target ?? pending);
  }

  const surface = treeSurface(true, ignoredPaths);
  const model = new FileTree({
    id: data.id,
    paths: data.paths,
    unloadedDirectories: data.unloadedDirectories,
    initialExpandedPaths: [...expanded],
    initialSelectedPaths: data.initialSelectedPaths,
    initialSearchQuery: data.query ?? undefined,
    ...surface,
    ...(data.writable === true
      ? {
          unsafeCSS: surface.unsafeCSS + writeTreeCSS(),
          labels: { ...surface.labels, contextMenuTrigger: t("tree.rowActions") },
          composition: {
            contextMenu: {
              enabled: true,
              triggerMode: "both" as const,
              buttonVisibility: "when-needed" as const,
              render: renderRowMenu,
              onClose: closeActiveRowMenu,
            },
          },
          dragAndDrop: {
            canDrag: (paths: readonly string[]) => {
              if (paths.length !== 1) return false;
              dragActive = true;
              return true;
            },
            canDrop: (event: FileTreeDropContext) => {
              if (event.draggedPaths.length !== 1) return false;
              const source = event.draggedPaths[0]!;
              if (event.target.kind === "directory" && event.target.directoryPath === null) return false;
              const targetDir =
                event.target.kind === "root" ? "" : stripTrailingSlash(event.target.directoryPath ?? "");
              return targetDir !== treeParentDir(source);
            },
            onDropComplete: (event: FileTreeDropResult) => {
              void handleDropComplete(event);
            },
            onDropError: (error: string, event: FileTreeDropContext) => {
              void handleDropError(error, event);
            },
          },
          renaming: {
            canRename: (item) => {
              renameActive = true;
              renameQuery = activeQuery === "" ? null : activeQuery;
              renameDraft = null;
              lastRenaming = { path: item.path, isFolder: item.isFolder };
              return true;
            },
            onRename: (event) => {
              renameActive = false;
              renameInFlight = true;
              void handleLibraryRename(event).finally(() => {
                renameInFlight = false;
              });
            },
            onError: (error) => {
              renameActive = false;
              void handleRenameError(error);
            },
          },
        }
      : {}),
    onSearchChange: (value) => {
      const next = value ?? "";
      // Starting an inline rename makes the library close its search box to
      // reveal the row; keep the reader's filter and restore it once the row
      // is still part of the filtered view.
      if (renameActive && next === "" && renameQuery !== null) {
        const query = renameQuery;
        queueMicrotask(() => {
          if (!renameActive) return;
          model.setSearch(query);
          const path = lastRenaming?.path ?? "";
          const matches = model.getSearchMatchingPaths();
          const visible = matches.some(
            (match) => match === path || match === path + "/" || match.startsWith(path + "/"),
          );
          if (!visible) {
            model.setSearch(null);
            applySearch("");
          }
        });
        return;
      }
      applySearch(next);
    },
    onExpandedChange: (path, open) => {
      if (open) expanded.add(path);
      else expanded.delete(path);
      remember(storageKey, [...expanded]);
    },
    // A folder opens in place; a file is a page of its own, so selecting one
    // asks the daemon for the same URL with the file named.
    onSelectionChange: (paths) => {
      if (suppressSelection || dragActive || renameActive || renameInFlight) return;
      const file = paths.find((path) => !path.endsWith("/"));
      if (file === undefined) {
        // A folder opens in place; selecting it would claim the file beside it
        // changed, so the folder is released and the file keeps the highlight.
        if (data.selected !== null) {
          for (const path of paths) if (path.endsWith("/")) model.getItem(path)?.deselect();
          model.getItem(data.selected)?.select();
        }
        return;
      }
      if (file === data.selected) return;
      // A row the filter hid is still selected behind the list; Enter on an
      // empty list must not open it. A row the reader can see is always fair
      // game, even when the query matched it only through its folder.
      if (activeQuery !== "" && !rowVisible(file)) return;
      // the click that just opened a second tab must not move this one too
      if (file === secondTab.path && Date.now() - secondTab.at < 1000) return;
      if (isEditorDirty()) {
        const target = file;
        void confirmDiscard().then((ok) => {
          if (ok) {
            try {
              sessionStorage.setItem(FOCUS_KEY, "1");
            } catch {
              // a reader with storage disabled simply lands on the page unfocused
            }
            allowUnload = true;
            window.location.assign(urlFor(target));
          } else {
            restoreTreeSelection();
          }
        });
        return;
      }
      // The next page opens with the tree focused, so arrow keys keep walking
      // the directory instead of falling back to the browser's scrolling.
      try {
        sessionStorage.setItem(FOCUS_KEY, "1");
      } catch {
        // a reader with storage disabled simply lands on the page unfocused
      }
      window.location.assign(urlFor(file));
    },
  });
  const fetchTreeChildren = async (
    dir: string,
  ): Promise<{ paths: string[]; unloaded: string[]; editable: string[]; hidden: number; ignored: string[] }> => {
    const url = `/__tree/${data.entry}/${dir === "" ? "" : segment(dir)}?gitignore=${hideIgnored ? 1 : 0}&hidden=${hideHidden ? 1 : 0}`;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`listing failed with ${response.status}`);
    const page = (await response.json()) as ChildPage;
    return {
      paths: page.paths,
      unloaded: page.unloadedDirectories,
      editable: page.editable ?? [],
      hidden: page.hidden ?? 0,
      ignored: page.ignored ?? [],
    };
  };
  const treeAncestors = (path: string): string[] => {
    const parts = path.replace(/\/+$/, "").split("/").filter(Boolean);
    const chain: string[] = [];
    for (let index = 1; index < parts.length; index++) chain.push(parts.slice(0, index).join("/") + "/");
    return chain;
  };
  let refreshSequence = 0;
  async function refreshTreeForFilters(): Promise<void> {
    const ticket = ++refreshSequence;
    const kept = new Set<string>();
    const anchorDirs = new Set<string>();
    const selectedPaths = model.getSelectedPaths();
    const anchors = selectedPaths.length > 0 ? selectedPaths : data.selected === null ? [] : [data.selected];
    for (const selected of anchors) {
      kept.add(selected);
      for (const ancestor of treeAncestors(selected)) {
        kept.add(ancestor);
        anchorDirs.add(ancestor);
      }
    }
    try {
      const visible = new Set<string>(kept);
      const editable = new Set<string>();
      const wantDirs = new Set<string>(anchorDirs);
      for (const path of expanded) wantDirs.add(path);
      const loaded = new Set<string>([""]);
      const nextHidden = new Map<string, number>();
      const previousIgnored = new Set(ignoredPaths);
      const nextIgnored = new Set<string>();
      const addPage = (
        prefix: string,
        page: { paths: string[]; unloaded: string[]; editable: string[]; hidden: number; ignored: string[] },
      ): void => {
        loaded.add(prefix);
        nextHidden.set(prefix, page.hidden);
        for (const path of page.ignored) nextIgnored.add(prefix + path);
        const unloadedHere = new Set(page.unloaded);
        for (const path of page.paths) {
          const full = prefix + path;
          visible.add(full);
          // A folder not marked unloaded already carries its children in this
          // page, which is how compacted chains arrive as loaded intermediates.
          if (full.endsWith("/") && !unloadedHere.has(path)) loaded.add(full);
        }
        for (const path of page.unloaded) visible.add(prefix + path);
        for (const path of page.editable) editable.add(prefix + path);
      };
      const rootPage = await fetchTreeChildren("");
      if (ticket !== refreshSequence) return;
      addPage("", rootPage);
      const dirs = [...wantDirs].sort(
        (left, right) => treeAncestors(left).length - treeAncestors(right).length,
      );
      for (const dir of dirs) {
        if (!visible.has(dir) || loaded.has(dir)) continue;
        const parent = treeAncestors(dir).at(-1) ?? "";
        if (!loaded.has(parent)) continue;
        const page = await fetchTreeChildren(dir);
        if (ticket !== refreshSequence) return;
        addPage(dir, page);
      }
      if (ticket !== refreshSequence) return;
      hiddenByDirectory.clear();
      for (const [prefix, count] of nextHidden) hiddenByDirectory.set(prefix, count);
      updateHiddenNote();
      for (const path of kept) {
        visible.add(path);
        if (previousIgnored.has(path)) nextIgnored.add(path);
      }
      for (const path of data.editable ?? []) if (visible.has(path)) editable.add(path);
      knownTreePaths.clear();
      for (const path of visible) knownTreePaths.add(path);
      ignoredPaths.clear();
      for (const path of nextIgnored) if (visible.has(path)) ignoredPaths.add(path);
      editablePaths.clear();
      for (const path of editable) editablePaths.add(path);
      model.resetPaths([...visible], {
        initialExpandedPaths: [...wantDirs].filter((path) => visible.has(path)),
        unloadedDirectories: [...visible].filter((path) => path.endsWith("/") && !loaded.has(path)),
      });
      if (activeQuery !== "") applySearch(activeQuery);
      revealSelectedOnce();
    } catch {
      // A failed refresh keeps the tree the reader already has.
    }
  }
  async function refreshPaneForFilters(): Promise<void> {
    if (data.selected !== null) return;
    await refreshPaneFromUrl(window.location.href);
  }
  window.addEventListener(TREE_GITIGNORE_EVENT, (event) => {
    const next = (event as CustomEvent<boolean>).detail;
    const value = typeof next === "boolean" ? next : readGitignore(data.gitignore);
    if (value === hideIgnored) return;
    hideIgnored = value;
    void refreshTreeForFilters();
    void refreshPaneForFilters();
  });
  window.addEventListener(TREE_HIDDEN_EVENT, (event) => {
    const next = (event as CustomEvent<boolean>).detail;
    const value = typeof next === "boolean" ? next : readHidden(data.hideHidden);
    if (value === hideHidden) return;
    hideHidden = value;
    void refreshTreeForFilters();
    void refreshPaneForFilters();
  });
  const loader = model.loadOnExpand(async (directory, { signal }) => {
    const trail = data.dir === "" ? "" : data.dir + "/";
    try {
      const response = await fetch(
        `/__tree/${data.entry}/${trail}${segment(directory)}?gitignore=${hideIgnored ? 1 : 0}&hidden=${hideHidden ? 1 : 0}`,
        { signal },
      );
      if (!response.ok) throw new Error(`listing failed with ${response.status}`);
      // The daemon answers with the directory's own children; the model wants
      // every path from the tree's root down. A path a local move or search
      // already brought in is left out, or the page's complete listing would
      // collide with the row the model already holds.
      const page = (await response.json()) as ChildPage;
      const fullPaths = page.paths.map((path) => directory + path);
      const missingPaths = fullPaths.filter((path) => !knownTreePaths.has(path));
      const missing = new Set(missingPaths);
      for (const path of fullPaths) knownTreePaths.add(path);
      for (const path of page.ignored ?? []) ignoredPaths.add(directory + path);
      hiddenByDirectory.set(directory, page.hidden ?? 0);
      updateHiddenNote();
      for (const path of page.editable ?? []) editablePaths.add(directory + path);
      const partition = partitionChildLoad(
        directory,
        page.paths,
        page.unloadedDirectories,
        missing,
      );
      // A compacted chain reaches here nested below the direct folder, which
      // the loader's page rejects; add its terminal folder through the model.
      for (const item of partition.chained) {
        try {
          model.add(item.path);
        } catch {
          // a path the model already holds is simply kept
        }
        if (item.unloaded) {
          try {
            model.markDirectoryUnloaded(item.path);
          } catch {
            // older tree model: the folder still loads on expand
          }
        }
      }
      // Restored folders can arrive after the first paint, so a selected row
      // that has not been found yet gets another chance; once it is on screen,
      // opening other folders must not pull the scroll position back to it.
      revealSelectedOnce();
      failedDirectory = null;
      folderRetry.hidden = true;
      return {
        paths: partition.paths,
        unloadedDirectories: partition.unloadedDirectories,
      };
    } catch (error) {
      if (!signal.aborted) {
        failedDirectory = directory;
        folderRetryText.textContent = t("tree.couldNotOpenNamed", { name: directory.replace(/\/$/, "") });
        folderRetry.hidden = false;
      }
      throw error;
    }
  });
  folderRetryButton.addEventListener("click", () => {
    if (failedDirectory === null) return;
    const target = failedDirectory;
    failedDirectory = null;
    folderRetry.hidden = true;
    loader.retry(target);
  });
  noMatchRetry.addEventListener("click", () => {
    if (activeQuery !== "") applySearch(activeQuery);
  });
  // Preact hydration keeps the SSR row height; on a coarse pointer the model
  // asks for 44px rows, so mount fresh to apply the larger touch target.
  if (typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches) {
    model.render({ fileTreeContainer: host });
  } else {
    model.hydrate({ fileTreeContainer: host });
  }
  // A link can carry a filter: apply the state the server already rendered, so
  // a query that matched nothing is not left looking like a broken filter. The
  // field keeps the query but not the focus: a page that opens into a text box
  // turns every arrow key into a cursor move.
  if (data.query !== null && data.query.trim() !== "") {
    applySearch(data.query);
    if (document.activeElement === host) host.blur();
  }
  if (hideIgnored !== data.gitignore || hideHidden !== data.hideHidden) {
    if (hideIgnored !== data.gitignore) writeGitignore(hideIgnored);
    if (hideHidden !== data.hideHidden) writeHidden(hideHidden);
    void refreshTreeForFilters();
    void refreshPaneForFilters();
  }
  // Filtering then walking is one gesture: Enter opens the first file the
  // filter found, and the down arrow hands the keyboard to that row. The
  // listener sits on the shadow root in the capture phase: the library's own
  // input handler stops the keydown inside the shadow tree, so a document
  // listener never sees it.
  host.shadowRoot?.addEventListener(
    "keydown",
    (event: Event) => {
      const keystroke = event as KeyboardEvent;
      // An input method commits a candidate with Enter and walks the candidate
      // list with the arrow keys; neither is the reader asking for a row.
      if (keystroke.isComposing || keystroke.keyCode === 229) return;
      const key = keystroke.key;
      if (key !== "Enter" && key !== "ArrowDown") return;
      const source = event.composedPath()[0] as HTMLElement | undefined;
      if (source?.tagName !== "INPUT") return;
      // The inline rename input lives inside the row too: Enter belongs to the
      // rename commit, not to opening the row the filter found.
      if (source.closest('[role="treeitem"]') !== null) return;
      const rows = [...(host.shadowRoot?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? [])].filter(
        (candidate) => candidate.getBoundingClientRect().height > 0,
      );
      const row =
        rows.find((candidate) => !(candidate.getAttribute("data-item-path") ?? "").endsWith("/")) ?? rows[0];
      if (row === undefined) return;
      event.preventDefault();
      // the library also answers these keys; this row is the one the filter
      // found, so its answer would move the focus a second time
      event.stopPropagation();
      if (key === "ArrowDown") row.focus();
      else row.click();
    },
    true,
  );

  // The tree renders its own role inside the shadow root and takes no name
  // from the host, so it is named once it exists.
  host.shadowRoot?.querySelector('[role="tree"]')?.setAttribute("aria-label", t("tree.filesIn", { name: data.name }));
  // The footer teaches the arrow keys; a page that opens with nothing focused
  // answers them with the browser's own scrolling. The chosen row (or the
  // first one) takes focus without dragging the page anywhere.
  const drawerCollapsedAtBoot =
    document.querySelector("aside.tree[data-drawer]")?.hasAttribute("data-collapsed");
  if (document.activeElement === document.body && drawerCollapsedAtBoot !== true) {
    requestAnimationFrame(() => {
      const row =
        host.shadowRoot?.querySelector<HTMLElement>('[aria-selected="true"]') ??
        host.shadowRoot?.querySelector<HTMLElement>('[role="treeitem"]');
      row?.focus({ preventScroll: true });
    });
  }

  // Escape ends the filter wherever the focus is; the cursor goes back to the
  // tree, so the arrow keys the footer promises work again without another Tab.
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    // Escape during a composition cancels the candidate, not the filter.
    if (event.isComposing || event.keyCode === 229) return;
    if (inDialogPath(event) || dialogOpen()) return;
    // The editor owns Escape (and its textarea must keep focus while typing).
    if (editor !== null) return;
    const hasQuery = activeQuery !== "" || new URL(window.location.href).searchParams.has("q");
    if (hasQuery) {
      if (model.isSearchOpen()) model.closeSearch();
      applySearch("");
    }
    const drawerCollapsed =
      document.querySelector("aside.tree[data-drawer]")?.hasAttribute("data-collapsed");
    if (drawerCollapsed !== true) {
      requestAnimationFrame(() => {
        const row =
          host.shadowRoot?.querySelector<HTMLElement>('[aria-selected="true"]') ??
          host.shadowRoot?.querySelector<HTMLElement>('[role="treeitem"]');
        if (row !== null && row !== undefined) row.focus();
      });
    }
  });

  // "/" puts the cursor in the filter, the way a mail client does. Typing in a
  // field of its own keeps the keystroke.
  document.addEventListener("keydown", (event) => {
    if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target as HTMLElement | null;
    if (target !== null && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) {
      return;
    }
    // On a phone the field is inside the folded shelf: open it first, or the
    // shortcut does nothing at all.
    const aside = document.querySelector<HTMLElement>("aside.tree");
    if (aside?.hasAttribute("data-collapsed")) aside.querySelector<HTMLElement>(".tree-handle")?.click();
    const field = host.shadowRoot?.querySelector<HTMLInputElement>("input");
    if (field == null) return;
    event.preventDefault();
    requestAnimationFrame(() => field.focus());
  });

  const rowPath = (event: Event): string | null => {
    for (const node of event.composedPath()) {
      const element = node as HTMLElement;
      if (typeof element?.getAttribute !== "function") continue;
      const path = element.getAttribute("data-item-path");
      if (path !== null) return path;
    }
    return null;
  };

  // A folder's name is a link to its own directory page, which opens on its
  // README by default; the chevron and the rest of the row still expand it in
  // place. Capture on the shadow root keeps the library's row click out of it.
  host.shadowRoot?.addEventListener(
    "click",
    (event: Event) => {
      const click = event as MouseEvent;
      const source = event.composedPath()[0] as Element | undefined;
      const folder = rowPath(event);
      if (folder === null || !folder.endsWith("/")) return;
      if (!isFolderLinkClick(source)) return;
      event.preventDefault();
      event.stopPropagation();
      const target = directoryUrlFor(window.location.href, data.entry, folder);
      if (click.metaKey || click.ctrlKey || click.shiftKey) {
        window.open(target, "_blank", "noopener");
        return;
      }
      if (isEditorDirty()) {
        void confirmDiscard().then((ok) => {
          if (!ok) return;
          allowUnload = true;
          window.location.assign(target);
        });
        return;
      }
      window.location.assign(target);
    },
    true,
  );

  // Writable pages: the header buttons create in the page's own directory and
  // a right click on blank tree space does the same where the reader clicked.
  if (data.writable === true) {
    const aside = document.querySelector<HTMLElement>("aside.tree");
    aside?.addEventListener("click", (event) => {
      const target = event.target as HTMLElement | null;
      const trigger = target?.closest?.("[data-action]");
      if (!(trigger instanceof HTMLElement)) return;
      const action = trigger.getAttribute("data-action");
      if (action !== "new-file" && action !== "new-folder") return;
      event.preventDefault();
      void createAt(pageDir, action === "new-folder" ? "dir" : "file");
    });
    const openBlankMenu = (x: number, y: number, parent: string): void => {
      openTreeMenu({
        sections: createActions(parent),
        anchor: { x, y },
        label: t("tree.createInFolder"),
      });
    };
    const showBlankMenu = (event: Event): void => {
      const target = event.target as HTMLElement | null;
      if (target?.closest?.("a, button, input")) return;
      if (rowPath(event) !== null) return;
      const mouse = event as MouseEvent;
      event.preventDefault();
      openBlankMenu(mouse.clientX, mouse.clientY, pageDir);
    };
    document.querySelector<HTMLElement>(".tree-host")?.addEventListener("contextmenu", showBlankMenu);
    document.querySelector<HTMLElement>(".pane-empty")?.addEventListener("contextmenu", showBlankMenu);

    // A drag starts by selecting its source; the native dragend ends it.
    window.addEventListener("dragend", () => {
      dragActive = false;
    });

    // F2 is the tree's rename key, but a focused input owns its keys: stop
    // F2 from reaching the library's handler while any field is typing.
    host.shadowRoot?.addEventListener(
      "keydown",
      (event) => {
        if ((event as KeyboardEvent).key !== "F2") return;
        const target = event.composedPath()[0] as HTMLElement | undefined;
        if (
          target?.tagName === "INPUT" ||
          target?.tagName === "TEXTAREA" ||
          target?.tagName === "SELECT" ||
          target?.isContentEditable === true
        ) {
          event.stopPropagation();
        }
      },
      true,
    );

    host.shadowRoot?.addEventListener(
      "input",
      (event) => {
        const target = event.composedPath()[0] as HTMLInputElement | undefined;
        if (target?.hasAttribute?.("data-item-rename-input") === true) {
          renameDraft = target.value;
        }
      },
      true,
    );

    // Escape cancels inline rename without a rename callback; release the
    // selection guard once the library has handled the key.
    host.shadowRoot?.addEventListener(
      "keydown",
      (event) => {
        if ((event as KeyboardEvent).key !== "Escape") return;
        const target = event.composedPath()[0] as HTMLElement | undefined;
        if (target?.hasAttribute?.("data-item-rename-input") === true) {
          queueMicrotask(() => {
            renameActive = false;
            finishPendingCreateEdit();
          });
        }
      },
      true,
    );

    // Delete / Backspace trashes the focused or selected row. Fields keep
    // their keys, and a dialog owns the keyboard while it is open.
    document.addEventListener("keydown", (event) => {
      if (event.key !== "Delete" && event.key !== "Backspace") return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.isComposing || event.keyCode === 229) return;
      const typing = event.composedPath().some((node) => {
        const element = node as HTMLElement;
        return (
          element?.tagName === "INPUT" ||
          element?.tagName === "TEXTAREA" ||
          element?.tagName === "SELECT" ||
          element?.isContentEditable === true
        );
      });
      if (typing) return;
      if (inDialogPath(event) || dialogOpen()) return;
      const fromEvent = rowPath(event);
      const focused = model.getFocusedPath();
      const active = document.activeElement;
      const inTree =
        fromEvent !== null ||
        event.composedPath().includes(host) ||
        active === host ||
        (host.shadowRoot?.activeElement ?? null) !== null;
      if (!inTree) return;
      const target = fromEvent ?? focused;
      if (target === null || target === undefined) return;
      if (model.getItem(target) === null) return;
      event.preventDefault();
      void deleteAt(target);
    });

    // F2 renames the focused or selected row. The tree answers F2 itself when
    // a row holds focus; this covers the rest of the page and stays out of the
    // way while any input, textarea or editable element is typing.
    document.addEventListener("keydown", (event) => {
      if (event.key !== "F2" || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.isComposing || event.keyCode === 229) return;
      const typing = event.composedPath().some((node) => {
        const element = node as HTMLElement;
        return (
          element?.tagName === "INPUT" ||
          element?.tagName === "TEXTAREA" ||
          element?.tagName === "SELECT" ||
          element?.isContentEditable === true
        );
      });
      if (typing) return;
      if (inDialogPath(event) || dialogOpen()) return;
      const active = document.activeElement;
      const inTree =
        event.composedPath().includes(host) ||
        active === host ||
        (host.shadowRoot?.activeElement ?? null) !== null;
      if (!inTree) return;
      const target = model.getFocusedPath() ?? model.getSelectedPaths()[0] ?? undefined;
      if (target === undefined) return;
      if (startRenaming(target)) event.preventDefault();
    });

    // The pane header's Edit button opens the in-place editor for the open file.
    // Delegated so a pane refreshed in place keeps its Edit action alive.
    document.addEventListener("click", (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest(".browser-bar button.edit") === null) return;
      event.preventDefault();
      void startEdit();
    });

    // Cmd/Ctrl+S saves while editing; the browser's own save dialog stays out.
    document.addEventListener("keydown", (event) => {
      if (editor === null) return;
      if (event.key.toLowerCase() !== "s") return;
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      event.preventDefault();
      void saveEditor(editor);
    });

    // A reload, a link click or closing the tab asks before discarding edits.
    window.addEventListener("beforeunload", (event) => {
      if (!isEditorDirty() || allowUnload) return;
      event.preventDefault();
      (event as BeforeUnloadEvent).returnValue = "";
    });

    // A row-menu Edit on another file navigates here with a pending marker.
    if (data.selected !== null) {
      let pending: string | null = null;
      try {
        pending = sessionStorage.getItem(EDIT_PENDING_KEY);
        if (pending !== null) sessionStorage.removeItem(EDIT_PENDING_KEY);
      } catch {
        // storage disabled: the page simply opens in preview mode
      }
      if (pending === data.selected) void startEdit();
    }
  }

  // A modified click is the reader asking for a second tab, the way every link
  // on the web works; the tree's rows are buttons, so it is served here.
  // Stopping the pointer event does not stop the library's selection change,
  // which would also send this tab to the file: the row and a short window
  // keep it home.
  host.addEventListener(
    "pointerdown",
    (event) => {
      if (!(event.metaKey || event.ctrlKey || event.shiftKey || event.button === 1)) return;
      const path = rowPath(event);
      if (path === null || path.endsWith("/")) return;
      event.preventDefault();
      event.stopPropagation();
      secondTab = { path, at: Date.now() };
      window.open(urlFor(path), "_blank", "noopener");
    },
    true,
  );

  // Left and right belong to folders: on a file they used to pull focus back to
  // the selected row, undoing the reader's walk through the tree.
  host.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      const path = rowPath(event);
      if (path === null || path.endsWith("/")) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    },
    true,
  );

  /**
   * Bring the chosen row into view. The tree virtualises its rows, so the row
   * may not exist on the frame after hydration; it is retried until it does,
   * then nudged clear of the scroll box's edge, which "nearest" alone leaves
   * flush (and half-clipped by a subpixel).
   */
  const reveal = (path: string, focus: boolean, tries = 60): void => {
    const row = host.shadowRoot?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (row === null && tries > 0) {
      requestAnimationFrame(() => reveal(path, focus, tries - 1));
      return;
    }
    if (row !== null) selectedReveal.mark(path);
    model.scrollToPath(path, { focus: false, offset: focus ? "center" : "nearest" });
    requestAnimationFrame(() => {
      const chosen = host.shadowRoot?.querySelector<HTMLElement>('[aria-selected="true"]') ?? null;
      const scroller = scrollerOf(host);
      if (chosen !== null && scroller !== null) {
        const box = scroller.getBoundingClientRect();
        const rect = chosen.getBoundingClientRect();
        // Rows are one fixed height: leaving a whole row of headroom keeps the
        // edge from cutting a neighbour in half.
        const step = Math.max(1, Math.round(rect.height));
        if (rect.bottom > box.bottom - 2) scroller.scrollTop += rect.bottom - box.bottom + step;
        else if (rect.top < box.top + 2) scroller.scrollTop -= box.top - rect.top + step;
      }
      if (focus) {
        requestAnimationFrame(() => {
          host.shadowRoot?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
        });
      }
    });
  };
  /** Retry the initial reveal while restored folders are still arriving. */
  const revealSelectedOnce = (): void => {
    if (!selectedReveal.needed()) return;
    requestAnimationFrame(() => reveal(data.selected!, false, 6));
  };

  // A reveal at the first paint, and again whenever the column changes shape:
  // a resize without a reload would otherwise leave the row out of the box.
  if (data.selected !== null) {
    let fromTree = false;
    try {
      fromTree = sessionStorage.getItem(FOCUS_KEY) === "1";
      sessionStorage.removeItem(FOCUS_KEY);
    } catch {
      // no storage, no remembered focus
    }
    requestAnimationFrame(() => reveal(data.selected!, fromTree));
    new ResizeObserver(() => reveal(data.selected!, false, 1)).observe(host);
  }
}

const data = (window as unknown as { __openxTree?: TreeData }).__openxTree;
if (data !== undefined) {
  setLanguage(data.language);
  (window as unknown as { __openxTreeLoaded?: boolean }).__openxTreeLoaded = true;
  mountAside(data.aside, data.paths);
  // Boot after the shelf has hydrated, so the tree starts from the committed
  // DOM and the status lines it adds are ours alone.
  let booted = false;
  const start = (): void => {
    if (booted) return;
    booted = true;
    boot(data);
  };
  window.addEventListener("openx-aside-ready", start, { once: true });
  if ((window as unknown as { __openxAsideReady?: boolean }).__openxAsideReady === true) start();
}