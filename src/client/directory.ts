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
import { treeSurface, writeTreeCSS } from "../tree-options.ts";
import { mountAside, type AsideData } from "./aside.ts";
import { askConfirm } from "./confirm.tsx";
import { askMove } from "./move.tsx";

interface TreeData {
  id: string;
  paths: string[];
  unloadedDirectories: string[];
  initialExpandedPaths: string[];
  initialSelectedPaths: string[];
  entry: string;
  /** The page's directory, entry-relative and already percent-encoded. */
  dir: string;
  /** The folder's own name, for the tree's accessible name. */
  name: string;
  /** The filter the address carried, restored on the first paint. */
  query: string | null;
  selected: string | null;
  /** The shelf island's props. */
  aside: AsideData;
  /** Present only on a writable directory entry; absent on read-only pages. */
  writable?: boolean;
  /** Tree-relative file paths the server found editable; absent on read-only pages. */
  editable?: string[];
}

interface ChildPage {
  paths: string[];
  unloadedDirectories: string[];
  editable?: string[];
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

function joinRel(...parts: string[]): string {
  return parts
    .flatMap((part) => part.split("/"))
    .filter(Boolean)
    .join("/");
}

/** The page's own URL for a file, with the slashes left readable. */
function urlFor(file: string): string {
  const url = new URL(window.location.href);
  // The filter travels with the reader: opening a file from a narrowed list
  // must not reopen the whole folder.
  const query = url.searchParams.get("q");
  url.search = "?file=" + segment(file) + (query === null || query === "" ? "" : "&q=" + encodeURIComponent(query));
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
  // What the tree knows about, for the "no matches" line: the first paint's
  // paths plus every folder the reader has opened.
  const known = new Set(data.paths);
  // Files the server said are editable, keyed the way the tree names them.
  // The row menu offers Edit only for members of this set.
  const editablePaths = new Set(data.editable ?? []);
  // Status lines live outside the React island: created here so hydration and
  // later shelf re-renders never overwrite them.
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
    button.textContent = "Retry";
    button.hidden = true;
    line.append(span, button);
    return { line, span, button };
  };
  const noMatchStatus = makeStatus("tree-nomatch", "tree-nomatch-text", "tree-nomatch-retry", "No files match.");
  const retryStatus = makeStatus("tree-retry", "tree-retry-text", "tree-retry-button", "Couldn't open the folder.");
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
          ? `Looking further down for “${value}”…`
          : failed
            ? `Couldn't search further for “${value}”.`
            : `No files match “${value}”.`;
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
    const local = [...known].some((path) => {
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
      void fetch(`/__tree/${data.entry}/${trail}?q=${encodeURIComponent(query)}`)
        .then((response) => (response.ok ? (response.json() as Promise<{ paths: string[] }>) : { paths: [] }))
        .then((page) => {
          // An answer for a query the reader has already replaced is dropped,
          // or the list would end up showing a search nobody asked for.
          if (ticket !== findSequence) return;
          for (const path of page.paths) {
            if (known.has(path)) continue;
            known.add(path);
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
  const parentFor = (item: ContextMenuItem | null): string => {
    const bare = item === null ? "" : item.path.replace(/\/+$/, "");
    let inside = bare;
    if (item !== null && item.kind === "file") {
      const cut = bare.lastIndexOf("/");
      inside = cut === -1 ? "" : bare.slice(0, cut);
    }
    return joinRel(pageDir, inside);
  };
  let creating = false;
  async function createAt(parentEntryRel: string, kind: "file" | "dir"): Promise<void> {
    if (creating) return;
    creating = true;
    clearWriteError();
    try {
      const response = await fetch("/__write/" + data.entry, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ op: "create", parent: parentEntryRel, kind }),
      });
      let payload: { ok?: boolean; path?: string; message?: string } = {};
      try {
        payload = (await response.json()) as typeof payload;
      } catch {
        // a non-JSON answer falls into the generic message below
      }
      if (!response.ok || payload.ok !== true || typeof payload.path !== "string") {
        showWriteError(payload.message || "Could not create the entry.");
        return;
      }
      const entryPath = payload.path;
      markOwnChange(entryPath);
      const prefix = pageDir === "" ? "" : pageDir + "/";
      const rel = entryPath.startsWith(prefix) ? entryPath.slice(prefix.length) : entryPath;
      const treePath = rel + (kind === "dir" ? "/" : "");
      const parts = rel.split("/").filter(Boolean);
      let trail = "";
      for (let index = 0; index < parts.length - 1; index++) {
        trail += parts[index] + "/";
        if (!known.has(trail)) {
          known.add(trail);
          try {
            model.add(trail);
          } catch {
            // an ancestor that already exists is fine
          }
        }
        const ancestor = model.getItem(trail);
        if (ancestor !== null && "expand" in ancestor && !ancestor.isExpanded()) ancestor.expand();
      }
      known.add(treePath);
      if (kind === "file") editablePaths.add(treePath);
      try {
        model.add(treePath);
      } catch {
        // the loader may have brought it in already
      }
      // The acting tab selects the new row locally; opening a file waits for
      // the reader's next click, and the fresh name is ready to type over.
      suppressSelection = true;
      try {
        for (const selected of model.getSelectedPaths()) {
          if (selected !== treePath) model.getItem(selected)?.deselect();
        }
        const created = model.getItem(treePath);
        created?.select();
        created?.focus();
      } finally {
        suppressSelection = false;
      }
      model.scrollToPath(treePath, { focus: false, offset: "nearest" });
      startRenaming(treePath);
    } catch {
      showWriteError("Could not create the entry.");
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
      const entrySource = joinRel(pageDir, treeSourcePath.replace(/\/+$/, ""));
      const response = await fetch("/__write/" + data.entry, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ op: "duplicate", path: entrySource }),
      });
      let payload: { ok?: boolean; path?: string; kind?: string; message?: string } = {};
      try {
        payload = (await response.json()) as typeof payload;
      } catch {
        // a non-JSON answer falls into the generic message below
      }
      if (!response.ok || payload.ok !== true || typeof payload.path !== "string") {
        showWriteError(payload.message || "Could not duplicate the entry.");
        return;
      }
      const entryPath = payload.path;
      const kind = payload.kind === "dir" ? "dir" : "file";
      markOwnChange(entryPath);
      if (kind === "dir") markOwnSubtreeChange(entryPath);
      const prefix = pageDir === "" ? "" : pageDir + "/";
      const rel = entryPath.startsWith(prefix) ? entryPath.slice(prefix.length) : entryPath;
      const treePath = rel + (kind === "dir" ? "/" : "");
      const parts = rel.split("/").filter(Boolean);
      let trail = "";
      for (let index = 0; index < parts.length - 1; index++) {
        trail += parts[index] + "/";
        if (!known.has(trail)) {
          known.add(trail);
          try {
            model.add(trail);
          } catch {
            // an ancestor that already exists is fine
          }
        }
        const ancestor = model.getItem(trail);
        if (ancestor !== null && "expand" in ancestor && !ancestor.isExpanded()) ancestor.expand();
      }
      known.add(treePath);
      try {
        model.add(treePath);
      } catch {
        // the loader may have brought it in already
      }
      // The copy has children on disk but was not listed yet: let expanding it
      // fetch the subtree from the daemon instead of looking empty.
      if (kind === "dir") {
        try {
          model.markDirectoryUnloaded(treePath);
        } catch {
          // older tree model: the copy still shows as a folder
        }
      }
      // Select the new copy locally without opening it or moving the pane.
      suppressSelection = true;
      try {
        for (const selected of model.getSelectedPaths()) {
          if (selected !== treePath) model.getItem(selected)?.deselect();
        }
        const copied = model.getItem(treePath);
        copied?.select();
        copied?.focus();
      } finally {
        suppressSelection = false;
      }
      model.scrollToPath(treePath, { focus: false, offset: "nearest" });
    } catch {
      showWriteError("Could not duplicate the entry.");
    } finally {
      duplicating = false;
    }
  }
  const canonicalTree = (path: string, isFolder: boolean): string => (isFolder ? path + "/" : path);
  const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
  const treePathForEntry = (entryPath: string): string => {
    const prefix = pageDir === "" ? "" : pageDir + "/";
    return entryPath.startsWith(prefix) ? entryPath.slice(prefix.length) : entryPath;
  };
  const entryPathForTree = (treePath: string): string => joinRel(pageDir, treePath.replace(/\/+$/, ""));
  let lastRenaming: { path: string; isFolder: boolean } | null = null;
  let renameActive = false;
  let renameInFlight = false;
  let renameQuery: string | null = null;
  const startRenaming = (path?: string): boolean => {
    suppressSelection = true;
    try {
      return model.startRenaming(path);
    } finally {
      suppressSelection = false;
    }
  };

  async function renameRequest(
    entrySource: string,
    name: string,
    replace: boolean,
  ): Promise<{ ok: true; path: string } | { ok: false; status: number; message: string }> {
    try {
      const response = await fetch("/__write/" + data.entry, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ op: "rename", path: entrySource, name, replace }),
      });
      let payload: { ok?: boolean; path?: string; message?: string } = {};
      try {
        payload = (await response.json()) as typeof payload;
      } catch {
        // a non-JSON answer falls into the generic message below
      }
      if (response.ok && payload.ok === true && typeof payload.path === "string") {
        return { ok: true, path: payload.path };
      }
      return { ok: false, status: response.status, message: payload.message || "Could not rename the entry." };
    } catch {
      return { ok: false, status: 0, message: "Could not rename the entry." };
    }
  }

  async function moveRequest(
    entrySource: string,
    to: string,
    replace: boolean,
  ): Promise<{ ok: true; path: string } | { ok: false; status: number; message: string }> {
    try {
      const response = await fetch("/__write/" + data.entry, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ op: "move", path: entrySource, to, replace }),
      });
      let payload: { ok?: boolean; path?: string; message?: string } = {};
      try {
        payload = (await response.json()) as typeof payload;
      } catch {
        // a non-JSON answer falls into the generic message below
      }
      if (response.ok && payload.ok === true && typeof payload.path === "string") {
        return { ok: true, path: payload.path };
      }
      return { ok: false, status: response.status, message: payload.message || "Could not move the entry." };
    } catch {
      return { ok: false, status: 0, message: "Could not move the entry." };
    }
  }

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
    const prefix = canonicalTree(treePathForEntry(newEntryPath), true);
    markOwnChange(entryPathForTree(prefix));
    for (const path of known) {
      if (path.startsWith(prefix)) markOwnChange(entryPathForTree(path));
    }
  };

  const updatePanePath = (newSelected: string): void => {
    const base = nameOf(newSelected);
    const title = document.querySelector<HTMLElement>(".pane-title");
    if (title !== null) {
      title.textContent = base;
      title.title = newSelected;
    }
    const cut = newSelected.lastIndexOf("/");
    const dirLink = document.querySelector<HTMLElement>(".pane-dir");
    if (cut === -1) {
      dirLink?.remove();
    } else if (dirLink !== null) {
      dirLink.textContent = newSelected.slice(0, cut + 1);
    } else {
      const paneFile = document.querySelector<HTMLElement>(".pane-file");
      if (paneFile !== null) {
        const parentLink = document.createElement("a");
        parentLink.className = "pane-dir";
        parentLink.title = "Back to the folder";
        const query = new URL(window.location.href).searchParams.get("q");
        parentLink.href = query === null || query === "" ? "?" : "?q=" + encodeURIComponent(query);
        parentLink.textContent = newSelected.slice(0, cut + 1);
        const heading = paneFile.querySelector<HTMLElement>(".pane-heading");
        paneFile.insertBefore(parentLink, heading ?? paneFile.firstChild);
      }
    }
    const encoded = encodeRelPath(newSelected);
    const external = document.querySelector<HTMLAnchorElement>(".pane-tools a[target=_blank]");
    if (external !== null) external.setAttribute("href", encoded);
    for (const media of document.querySelectorAll<HTMLImageElement | HTMLMediaElement | HTMLIFrameElement>(
      ".pane-image img, figure.pane-media video, figure.pane-media audio, iframe.pane-frame",
    )) {
      media.setAttribute("src", encoded);
      if (media instanceof HTMLImageElement) media.alt = base;
    }
    if (title !== null) document.title = base + " · " + data.name;
  };

  const confirmReplace = (destinationPublic: string): Promise<boolean> => {
    const name = nameOf(destinationPublic);
    return askConfirm({
      title: "Replace “" + name + "”?",
      description: "“" + destinationPublic + "” already exists in this folder. Replacing it overwrites the existing file.",
      confirmLabel: "Replace",
    });
  };

  const expandTreeFolder = (treeTrail: string): void => {
    if (treeTrail === "") return;
    const trail = treeTrail.endsWith("/") ? treeTrail : treeTrail + "/";
    if (!known.has(trail)) {
      known.add(trail);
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
  const applyLocalRename = (options: {
    sourcePublic: string;
    destinationPublic: string;
    isFolder: boolean;
    modelAtSource: boolean;
    replacedTarget: boolean;
    newEntryPath: string;
    revealDestination?: boolean;
    selectMoved?: boolean;
  }): void => {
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
    const remapTree = (path: string): string => {
      if (isFolder) {
        return path === sourceCanonical || path.startsWith(sourceCanonical)
          ? destinationCanonical + path.slice(sourceCanonical.length)
          : path;
      }
      return path === sourceCanonical ? destinationCanonical : path;
    };
    if (replacedTarget) {
      known.delete(destinationCanonical);
      editablePaths.delete(destinationCanonical);
      if (destinationCanonical !== sourceCanonical && model.getItem(destinationCanonical) !== null) {
        suppressSelection = true;
        try {
          model.remove(destinationCanonical);
        } finally {
          suppressSelection = false;
        }
      }
    }
    const nextKnown = new Set<string>();
    for (const path of known) nextKnown.add(remapTree(path));
    known.clear();
    for (const path of nextKnown) known.add(path);
    const nextEditable = new Set<string>();
    for (const path of editablePaths) nextEditable.add(remapTree(path));
    editablePaths.clear();
    for (const path of nextEditable) editablePaths.add(path);
    const nextExpanded = new Set<string>();
    let expandedChanged = false;
    for (const path of expanded) {
      const mapped = remapTree(path);
      if (mapped !== path) expandedChanged = true;
      nextExpanded.add(mapped);
    }
    if (expandedChanged) {
      expanded.clear();
      for (const path of nextExpanded) expanded.add(path);
      remember(storageKey, [...expanded]);
    }
    if (modelAtSource) {
      suppressSelection = true;
      try {
        model.move(sourceCanonical, destinationCanonical);
      } catch {
        try {
          model.resetPaths([...known], { initialExpandedPaths: [...expanded] });
        } catch {
          // the next load will read the server's state again
        }
      } finally {
        suppressSelection = false;
      }
    }
    const oldSelected = data.selected;
    let newSelected: string | null = null;
    if (oldSelected !== null) {
      let mapped = oldSelected;
      if (isFolder && (oldSelected === sourcePublic || oldSelected.startsWith(sourcePublic + "/"))) {
        mapped = destinationPublic + oldSelected.slice(sourcePublic.length);
      } else if (!isFolder && oldSelected === sourcePublic) {
        mapped = destinationPublic;
      }
      if (mapped !== oldSelected) newSelected = mapped;
    }
    let selectedTreePath: string | null = null;
    if (newSelected !== null) {
      data.selected = newSelected;
      selectedTreePath = canonicalTree(newSelected, false);
      suppressSelection = true;
      try {
        const item = model.getItem(selectedTreePath);
        if (item !== null) {
          for (const selected of model.getSelectedPaths()) {
            if (selected !== selectedTreePath) model.getItem(selected)?.deselect();
          }
          if (!item.isSelected()) item.select();
        }
      } finally {
        suppressSelection = false;
      }
      history.replaceState(null, "", urlFor(newSelected));
      updatePanePath(newSelected);
    } else if (selectMoved) {
      selectedTreePath = destinationCanonical;
      suppressSelection = true;
      try {
        const item = model.getItem(selectedTreePath);
        if (item !== null) {
          for (const selected of model.getSelectedPaths()) {
            if (selected !== selectedTreePath) model.getItem(selected)?.deselect();
          }
          if (!item.isSelected()) item.select();
        }
      } finally {
        suppressSelection = false;
      }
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
      applyLocalRename({
        sourcePublic,
        destinationPublic,
        isFolder,
        modelAtSource: false,
        replacedTarget: false,
        newEntryPath: result.path,
      });
      return;
    }
    // The tree moved the row optimistically; put it back before reporting the
    // refusal so a failed rename never leaves the local tree changed.
    if (sourceCanonical !== destinationCanonical) {
      suppressSelection = true;
      try {
        model.move(destinationCanonical, sourceCanonical);
      } catch {
        // the next load will read the server's state again
      } finally {
        suppressSelection = false;
      }
    }
    if (result.status === 409 && !isFolder) {
      if (!(await confirmReplace(destinationPublic))) return;
      const retry = await renameRequest(entrySource, name, true);
      if (retry.ok) {
        applyLocalRename({
          sourcePublic,
          destinationPublic,
          isFolder,
          modelAtSource: true,
          replacedTarget: true,
          newEntryPath: retry.path,
        });
        return;
      }
      showWriteError(retry.message);
      return;
    }
    showWriteError(result.message);
  }

  async function handleRenameError(message: string): Promise<void> {
    const info = lastRenaming;
    const marker = '" already exists.';
    if (info !== null && !info.isFolder && message.startsWith('"') && message.endsWith(marker)) {
      const destinationPublic = message.slice(1, -marker.length);
      const parent = info.path.slice(0, info.path.lastIndexOf("/") + 1);
      const name = nameOf(destinationPublic);
      const targetPublic = parent + name;
      clearWriteError();
      if (!(await confirmReplace(targetPublic))) return;
      const retry = await renameRequest(joinRel(pageDir, info.path), name, true);
      if (retry.ok) {
        applyLocalRename({
          sourcePublic: info.path,
          destinationPublic: targetPublic,
          isFolder: false,
          modelAtSource: true,
          replacedTarget: true,
          newEntryPath: retry.path,
        });
      } else {
        showWriteError(retry.message);
      }
      return;
    }
    showWriteError(message);
  }

  const countLabel = (value: number, singular: string, plural: string): string =>
    value + " " + (value === 1 ? singular : plural);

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
    try {
      const response = await fetch("/__write/" + data.entry, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ op: "delete", path: entrySource, dryRun: true }),
      });
      let payload: DeletePayload = {};
      try {
        payload = (await response.json()) as DeletePayload;
      } catch {
        // a non-JSON answer falls into the generic message below
      }
      if (
        response.ok &&
        payload.ok === true &&
        (payload.kind === "file" || payload.kind === "dir") &&
        typeof payload.files === "number" &&
        typeof payload.folders === "number" &&
        typeof payload.name === "string"
      ) {
        return { ok: true, kind: payload.kind, files: payload.files, folders: payload.folders, name: payload.name };
      }
      return { ok: false, message: payload.message || "Could not delete the entry." };
    } catch {
      return { ok: false, message: "Could not delete the entry." };
    }
  }

  async function deleteRequest(
    entrySource: string,
    recursive: boolean,
  ): Promise<
    | { ok: true; path: string; kind: "file" | "dir"; name: string }
    | { ok: false; status: number; reason: string | null; message: string }
  > {
    try {
      const body: Record<string, unknown> = { op: "delete", path: entrySource };
      if (recursive) body.recursive = true;
      const response = await fetch("/__write/" + data.entry, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify(body),
      });
      let payload: DeletePayload = {};
      try {
        payload = (await response.json()) as DeletePayload;
      } catch {
        // a non-JSON answer falls into the generic message below
      }
      if (
        response.ok &&
        payload.ok === true &&
        typeof payload.path === "string" &&
        (payload.kind === "file" || payload.kind === "dir") &&
        typeof payload.name === "string"
      ) {
        return { ok: true, path: payload.path, kind: payload.kind, name: payload.name };
      }
      return {
        ok: false,
        status: response.status,
        reason: typeof payload.reason === "string" ? payload.reason : null,
        message: payload.message || "Could not delete the entry.",
      };
    } catch {
      return { ok: false, status: 0, reason: null, message: "Could not delete the entry." };
    }
  }

  /** Replace the open file's pane with a quiet "deleted" state and drop ?file=. */
  const showDeletedPane = (deletedPublic: string): void => {
    data.selected = null;
    const address = new URL(window.location.href);
    address.searchParams.delete("file");
    history.replaceState(null, "", address.toString());
    document.title = data.name;
    const pane = document.querySelector<HTMLElement>("section.pane");
    if (pane === null) return;
    pane.classList.remove("frame");
    pane.removeAttribute("aria-labelledby");
    pane.setAttribute("aria-label", "File deleted");
    pane.replaceChildren();
    const wrap = document.createElement("div");
    wrap.className = "pane-empty pane-deleted";
    wrap.setAttribute("role", "status");
    const title = document.createElement("h1");
    title.textContent = "File deleted";
    const detail = document.createElement("p");
    detail.textContent = "\u201c" + nameOf(deletedPublic) + "\u201d was moved to the Trash.";
    const hint = document.createElement("p");
    hint.className = "hint";
    const link = document.createElement("a");
    link.href = data.query === null || data.query.trim() === "" ? "?" : "?q=" + encodeURIComponent(data.query);
    link.textContent = "Show this folder";
    hint.append(link, document.createTextNode(" or choose another file in the tree."));
    wrap.append(title, detail, hint);
    pane.append(wrap);
  };

  const applyLocalDelete = (publicPath: string, entryPath: string, isFolder: boolean): void => {
    const canonicalSource = canonicalTree(publicPath, isFolder);
    markOwnChange(entryPath);
    if (isFolder) {
      const prefix = publicPath + "/";
      for (const path of known) {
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
    for (const path of [...known]) {
      if (path === canonicalSource || (isFolder && path.startsWith(publicPath + "/"))) {
        known.delete(path);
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
    suppressSelection = true;
    try {
      if (model.getItem(canonicalSource) !== null) model.remove(canonicalSource, { recursive: true });
    } catch {
      // the next load reads the server's state again
    } finally {
      suppressSelection = false;
    }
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
        showWriteError("The entry root cannot be deleted.");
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
        const scope =
          countLabel(preview.files, "file", "files") + " and " + countLabel(preview.folders, "folder", "folders");
        const first = await askConfirm({
          title: "Delete \u201c" + name + "\u201d?",
          description:
            "This folder is not empty: it contains " + scope + ". You will be asked to confirm once more.",
          confirmLabel: "Continue",
        });
        if (!first) return;
        const second = await askConfirm({
          title: "Delete \u201c" + name + "\u201d and everything inside?",
          description: scope + " will be moved to the system Trash. You can restore them from the Trash.",
          confirmLabel: "Delete",
        });
        if (!second) return;
      } else {
        const confirmed = await askConfirm({
          title: "Delete \u201c" + name + "\u201d?",
          description:
            "\u201c" + publicPath + "\u201d will be moved to the system Trash. You can restore it from the Trash.",
          confirmLabel: "Delete",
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

  const stripTrailingSlash = (path: string): string => path.replace(/\/+$/, "");
  const pageRelative = (entryPath: string): string | null => {
    if (pageDir === "") return entryPath;
    const prefix = pageDir + "/";
    return entryPath.startsWith(prefix) ? entryPath.slice(prefix.length) : null;
  };
  const treeParentDir = (treePath: string): string => {
    const bare = stripTrailingSlash(treePath);
    const cut = bare.lastIndexOf("/");
    return cut === -1 ? "" : bare.slice(0, cut);
  };
  const rollbackTreeMove = (sourceCanonical: string, destinationCanonical: string): void => {
    if (sourceCanonical === destinationCanonical) return;
    suppressSelection = true;
    try {
      model.move(destinationCanonical, sourceCanonical);
    } catch {
      // the next load will read the server's state again
    } finally {
      suppressSelection = false;
    }
  };
  const navigateToEntryFile = (entryPath: string): void => {
    const url = new URL("/d/" + data.entry + "/", window.location.origin);
    const query = new URL(window.location.href).searchParams.get("q");
    url.search = "?file=" + segment(entryPath) + (query === null || query === "" ? "" : "&q=" + encodeURIComponent(query));
    window.location.assign(url.toString());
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
    if (newSelectedEntry !== null) {
      markOwnChange(newSelectedEntry);
      navigateToEntryFile(newSelectedEntry);
      return;
    }
    const sourceCanonical = canonicalTree(sourcePublic, isFolder);
    const affected = [...known].filter((path) => path === sourceCanonical || path.startsWith(sourceCanonical));
    for (const path of affected) known.delete(path);
    suppressSelection = true;
    try {
      model.remove(sourceCanonical, isFolder ? { recursive: true } : undefined);
    } catch {
      // the next load will read the server's state again
    } finally {
      suppressSelection = false;
    }
    let expandedChanged = false;
    for (const path of affected) {
      if (expanded.delete(path)) expandedChanged = true;
    }
    if (expandedChanged) remember(storageKey, [...expanded]);
    clearWriteError();
  };

  async function submitMove(
    sourcePublic: string,
    isFolder: boolean,
    targetEntryDir: string,
    localState: "moved" | "at-source",
  ): Promise<void> {
    const sourceName = nameOf(sourcePublic);
    const sourceEntry = joinRel(pageDir, sourcePublic);
    const destinationEntry = joinRel(targetEntryDir, sourceName);
    const destinationPublic = pageRelative(destinationEntry);
    const sourceCanonical = canonicalTree(sourcePublic, isFolder);
    const destinationCanonical = destinationPublic === null ? null : canonicalTree(destinationPublic, isFolder);
    const rollback = (): void => {
      if (localState === "moved" && destinationCanonical !== null) {
        rollbackTreeMove(sourceCanonical, destinationCanonical);
      }
    };
    const applySuccess = (newEntryPath: string, replacedTarget: boolean, modelAtSource: boolean): void => {
      if (destinationPublic !== null && destinationCanonical !== null) {
        applyLocalRename({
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
    showWriteBusy("Moving “" + sourceName + "”…");
    const first = await moveRequest(sourceEntry, targetEntryDir, false);
    if (first.ok) {
      const replacedTarget = localState === "at-source" && destinationCanonical !== null && model.getItem(destinationCanonical) !== null;
      applySuccess(first.path, replacedTarget, localState === "at-source");
      return;
    }
    if (first.status === 409 && !isFolder) {
      rollback();
      clearWriteError();
      const label = destinationPublic ?? destinationEntry;
      if (!(await confirmReplace(label))) return;
      showWriteBusy("Moving “" + sourceName + "”…");
      const retry = await moveRequest(sourceEntry, targetEntryDir, true);
      if (retry.ok) {
        const replacedTarget = destinationCanonical !== null && model.getItem(destinationCanonical) !== null;
        applySuccess(retry.path, replacedTarget, true);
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
    await submitMove(sourcePublic, isFolder, targetDir, "at-source");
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
      showWriteError("Move one item at a time.");
      return;
    }
    await submitMove(info.sourcePublic, info.isFolder, info.targetEntryDir, "moved");
  }
  async function handleDropError(message: string, event: FileTreeDropContext): Promise<void> {
    const info = dropInfo(event);
    if (info === null) {
      showWriteError(message);
      return;
    }
    await submitMove(info.sourcePublic, info.isFolder, info.targetEntryDir, "at-source");
  }

  interface MenuAction {
    id: string;
    label: string;
    run: () => void;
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
  }
  type MenuSection = MenuAction[];
  const menuButton = (label: string, onPick: () => void): HTMLButtonElement => {
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("role", "menuitem");
    button.textContent = label;
    button.addEventListener("click", onPick);
    return button;
  };
  const fillMenu = (menu: HTMLElement, sections: MenuSection[]): void => {
    sections.forEach((section, index) => {
      if (index > 0) menu.append(document.createElement("hr"));
      for (const action of section) {
        const button = menuButton(action.label, action.run);
        button.dataset.action = action.id;
        menu.append(button);
      }
    });
  };
  const menuHeight = (sections: MenuSection[]): number =>
    8 + sections.reduce((sum, section) => sum + section.length * 30, 0) + Math.max(0, sections.length - 1) * 9;
  const createActions = (parentEntryRel: string): MenuSection[] => [
    [
      {
        id: "new-file",
        label: "New file",
        run: () => {
          void createAt(parentEntryRel, "file");
        },
      },
      {
        id: "new-folder",
        label: "New folder",
        run: () => {
          void createAt(parentEntryRel, "dir");
        },
      },
    ],
  ];
  const wireMenuKeys = (menu: HTMLElement, close: () => void): void => {
    menu.addEventListener("keydown", (event) => {
      const key = (event as KeyboardEvent).key;
      if (key === "Escape") {
        event.preventDefault();
        close();
        return;
      }
      if (key !== "ArrowDown" && key !== "ArrowUp") return;
      const buttons = [...menu.querySelectorAll<HTMLButtonElement>("button")];
      if (buttons.length === 0) return;
      event.preventDefault();
      const active = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const next = key === "ArrowDown" ? (active + 1) % buttons.length : (active - 1 + buttons.length) % buttons.length;
      buttons[next]!.focus();
    });
  };
  function renderRowMenu(item: ContextMenuItem, context: ContextMenuOpenContext): HTMLElement {
    const menu = document.createElement("div");
    menu.className = "openx-tree-menu";
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "Row actions");
    const parent = parentFor(item);
    const closing = (run: () => void) => () => {
      context.close();
      run();
    };
    const sections: MenuSection[] = [];
    if (item.kind === "file" && data.writable === true && editablePaths.has(item.path)) {
      sections.push([
        {
          id: "edit",
          label: "Edit",
          run: () => {
            context.close({ restoreFocus: false });
            void startEditFromMenu(item.path);
          },
        },
      ]);
    }
    sections.push(
      [
        {
          id: "rename",
          label: "Rename",
          run: () => {
            context.close({ restoreFocus: false });
            startRenaming(item.path);
          },
        },
        {
          id: "move-to",
          label: "Move to…",
          run: closing(() => {
            void openMoveDialog(item);
          }),
        },
        {
          id: "duplicate",
          label: "Duplicate",
          run: closing(() => {
            void duplicateAt(item.path);
          }),
        },
        {
          id: "delete",
          label: "Delete",
          run: closing(() => {
            void deleteAt(item.path);
          }),
        },
      ],
      ...createActions(parent).map((section) => section.map((action) => ({ ...action, run: closing(action.run) }))),
    );
    fillMenu(menu, sections);
    wireMenuKeys(menu, () => context.close());
    const rect = context.anchorRect;
    const width = 164;
    const height = menuHeight(sections);
    const left = Math.max(4, Math.min(rect.left, window.innerWidth - width - 4));
    const top = Math.max(4, Math.min(rect.bottom + 2, window.innerHeight - height - 4));
    menu.style.left = left + "px";
    menu.style.top = top + "px";
    return menu;
  }

  let editor: EditorState | null = null;
  let allowUnload = false;
  const isEditorDirty = (): boolean => editor !== null && editor.textarea.value !== editor.loadedContent;
  const confirmDiscard = (): Promise<boolean> => {
    if (!isEditorDirty()) return Promise.resolve(true);
    return askConfirm({
      title: "Discard unsaved changes?",
      description: "Your edits to this file have not been saved. Discarding them cannot be undone.",
      confirmLabel: "Discard",
      cancelLabel: "Keep editing",
    });
  };
  const setEditorHook = (encodedPath: string | null, handler?: () => void): void => {
    const bridge = window as unknown as { __openxEditor?: { path: string; onExternalChange?: () => void } };
    if (encodedPath === null) delete bridge.__openxEditor;
    else bridge.__openxEditor = { path: encodedPath, onExternalChange: handler };
  };
  const showPaneEditError = (message: string): void => {
    const section = document.querySelector<HTMLElement>("section.pane");
    const header = section?.querySelector<HTMLElement>("header.pane-head") ?? null;
    if (section === null || header === null) return;
    let note = section.querySelector<HTMLElement>("p.pane-edit-note.pane-edit-error");
    if (note === null) {
      note = document.createElement("p");
      note.className = "pane-edit-note pane-edit-error";
      note.setAttribute("role", "alert");
      header.insertAdjacentElement("afterend", note);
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
    if (data.selected === null) return;
    suppressSelection = true;
    try {
      for (const selected of model.getSelectedPaths()) {
        if (selected !== data.selected) model.getItem(selected)?.deselect();
      }
      const item = model.getItem(data.selected);
      if (item !== null && !item.isSelected()) item.select();
    } finally {
      suppressSelection = false;
    }
  };
  async function editRequest(entryPath: string, body: Record<string, unknown>): Promise<{ status: number; payload: EditPayload }> {
    try {
      const response = await fetch("/__write/" + data.entry, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ ...body, path: entryPath }),
      });
      let payload: EditPayload = {};
      try {
        payload = (await response.json()) as EditPayload;
      } catch {
        // a non-JSON answer becomes the generic message below
      }
      return { status: response.status, payload };
    } catch {
      return { status: 0, payload: { message: "Could not reach the daemon." } };
    }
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
        (status === 403 ? "This entry is read-only." : "Could not open the file for editing."),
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
    state.stateLabel.textContent = "Editing";
    state.textarea.focus();
  }
  async function saveEditor(state: EditorState, overwrite = false): Promise<void> {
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
        ...(overwrite ? { overwrite: true } : {}),
      });
      if (editor !== state) return;
      if (status === 409) {
        clearOwnChange(state.entryPath);
        state.conflictText.textContent = payload.message || "The file changed on disk since it was opened.";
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
      showEditorMessage(state, payload.message || "Could not save the file.", "error");
    } catch {
      clearOwnChange(state.entryPath);
      if (editor === state) showEditorMessage(state, "Could not save the file.", "error");
    } finally {
      if (editor === state) state.saving = false;
    }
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
    const entryPath = joinRel(pageDir, treePath);
    clearPaneEditError();
    const loaded = await fetchEditable(entryPath);
    if (!loaded.ok) {
      showPaneEditError(loaded.message);
      return;
    }
    if (editor !== null) exitEditor(false);
    const section = document.querySelector<HTMLElement>("section.pane");
    if (section === null) return;
    const header = section.querySelector<HTMLElement>("header.pane-head");
    const editButton = header?.querySelector<HTMLButtonElement>("button.edit") ?? null;
    const editButtonDisplay = editButton?.style.display ?? "";
    const root = document.createElement("div");
    root.className = "pane-editor";
    const bar = document.createElement("div");
    bar.className = "editor-bar";
    const stateLabel = document.createElement("span");
    stateLabel.className = "editor-state";
    stateLabel.textContent = "Editing";
    const saveButton = document.createElement("button");
    saveButton.type = "button";
    saveButton.className = "editor-save";
    saveButton.textContent = "Save";
    const cancelButton = document.createElement("button");
    cancelButton.type = "button";
    cancelButton.className = "editor-cancel";
    cancelButton.textContent = "Cancel";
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
    reloadButton.textContent = "Reload";
    const overwriteButton = document.createElement("button");
    overwriteButton.type = "button";
    overwriteButton.className = "editor-overwrite";
    overwriteButton.textContent = "Overwrite";
    conflict.append(conflictText, reloadButton, overwriteButton);
    const textarea = document.createElement("textarea");
    textarea.className = "editor-text";
    textarea.value = loaded.content;
    textarea.setAttribute("aria-label", "File contents");
    textarea.setAttribute("spellcheck", "false");
    textarea.setAttribute("autocapitalize", "off");
    textarea.setAttribute("autocomplete", "off");
    textarea.setAttribute("autocorrect", "off");
    textarea.wrap = "off";
    root.append(bar, notice, conflict, textarea);
    if (header !== null) header.insertAdjacentElement("afterend", root);
    else section.prepend(root);
    section.classList.add("pane-editor-open");
    if (editButton !== null) editButton.style.display = "none";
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
    };
    editor = state;
    setEditorHook(encodeRelPath(entryPath), () => {
      if (editor !== state) return;
      showEditorMessage(state, "This file changed on disk.", "notice");
    });
    textarea.addEventListener("input", () => {
      stateLabel.textContent = isEditorDirty() ? "Editing · Unsaved changes" : "Editing";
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
        title: "Overwrite the file on disk?",
        description:
          "The file changed on disk after you opened it. Overwriting replaces those changes with your version.",
        confirmLabel: "Overwrite",
        cancelLabel: "Cancel",
      }).then((ok) => {
        if (ok && editor === state) void saveEditor(state, true);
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

  const model = new FileTree({
    id: data.id,
    paths: data.paths,
    unloadedDirectories: data.unloadedDirectories,
    initialExpandedPaths: [...expanded],
    initialSelectedPaths: data.initialSelectedPaths,
    initialSearchQuery: data.query ?? undefined,
    ...treeSurface(),
    ...(data.writable === true
      ? {
          unsafeCSS: treeSurface().unsafeCSS + writeTreeCSS(),
          labels: { ...treeSurface().labels, contextMenuTrigger: "Row actions" },
          composition: {
            contextMenu: {
              enabled: true,
              triggerMode: "both" as const,
              buttonVisibility: "always" as const,
              render: renderRowMenu,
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
  const loader = model.loadOnExpand(async (directory, { signal }) => {
    const trail = data.dir === "" ? "" : data.dir + "/";
    try {
      const response = await fetch(`/__tree/${data.entry}/${trail}${segment(directory)}`, { signal });
      if (!response.ok) throw new Error(`listing failed with ${response.status}`);
      // The daemon answers with the directory's own children; the model wants
      // every path from the tree's root down. A path a local move or search
      // already brought in is left out, or the page's complete listing would
      // collide with the row the model already holds.
      const page = (await response.json()) as ChildPage;
      const fullPaths = page.paths.map((path) => directory + path);
      const missingPaths = fullPaths.filter((path) => !known.has(path));
      const missing = new Set(missingPaths);
      for (const path of fullPaths) known.add(path);
      for (const path of page.editable ?? []) editablePaths.add(directory + path);
      const missingUnloaded = page.unloadedDirectories
        .map((path) => directory + path)
        .filter((path) => missing.has(path));
      // Restored folders arrive after the first paint; the chosen row only
      // exists once they are in, so the reveal runs again after each load.
      if (data.selected !== null) requestAnimationFrame(() => reveal(data.selected!, false, 6));
      failedDirectory = null;
      folderRetry.hidden = true;
      return {
        paths: missingPaths,
        unloadedDirectories: missingUnloaded,
      };
    } catch (error) {
      if (!signal.aborted) {
        failedDirectory = directory;
        folderRetryText.textContent = `Couldn't open ${directory.replace(/\/$/, "")}.`;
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
  host.shadowRoot?.querySelector('[role="tree"]')?.setAttribute("aria-label", `Files in ${data.name}`);
  // The footer teaches the arrow keys; a page that opens with nothing focused
  // answers them with the browser's own scrolling. The chosen row (or the
  // first one) takes focus without dragging the page anywhere.
  if (document.activeElement === document.body) {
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
    // A dialog has its own Escape: it closes the sheet and hands focus back to
    // the button that opened it, so stay out of the way. The path is read here
    // because the dialog may already have closed by the time this bubble runs.
    const inDialog = event.composedPath().some((node) => {
      return (node as HTMLElement)?.getAttribute?.("data-slot") === "dialog-content";
    });
    if (inDialog) return;
    // The editor owns Escape (and its textarea must keep focus while typing).
    if (editor !== null) return;
    const hasQuery = activeQuery !== "" || new URL(window.location.href).searchParams.has("q");
    if (hasQuery) {
      if (model.isSearchOpen()) model.closeSearch();
      applySearch("");
    }
    requestAnimationFrame(() => {
      const row =
        host.shadowRoot?.querySelector<HTMLElement>('[aria-selected="true"]') ??
        host.shadowRoot?.querySelector<HTMLElement>('[role="treeitem"]');
      if (row !== null && row !== undefined) row.focus();
    });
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
    field.focus();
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
    let blankMenu: HTMLElement | null = null;
    const closeBlankMenu = (): void => {
      if (blankMenu === null) return;
      const menu = blankMenu;
      blankMenu = null;
      menu.remove();
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", onKey, true);
    };
    const outside = (event: Event): void => {
      if (blankMenu !== null && event.composedPath().includes(blankMenu)) return;
      closeBlankMenu();
    };
    const onKey = (event: Event): void => {
      if ((event as KeyboardEvent).key !== "Escape") return;
      event.preventDefault();
      closeBlankMenu();
    };
    const openBlankMenu = (x: number, y: number, parent: string): void => {
      closeBlankMenu();
      const menu = document.createElement("div");
      menu.className = "tree-menu";
      menu.setAttribute("role", "menu");
      menu.setAttribute("aria-label", "Create in this folder");
      const sections: MenuSection[] = createActions(parent).map((section) =>
        section.map((action) => ({
          ...action,
          run: () => {
            closeBlankMenu();
            action.run();
          },
        })),
      );
      fillMenu(menu, sections);
      menu.style.left = Math.max(4, Math.min(x, window.innerWidth - 164)) + "px";
      menu.style.top = Math.max(4, Math.min(y, window.innerHeight - menuHeight(sections))) + "px";
      wireMenuKeys(menu, closeBlankMenu);
      document.body.appendChild(menu);
      blankMenu = menu;
      document.addEventListener("pointerdown", outside, true);
      document.addEventListener("keydown", onKey, true);
      menu.querySelector<HTMLButtonElement>("button")?.focus();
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
      if (document.querySelector('[data-slot="dialog-content"]') !== null) return;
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
      if (document.querySelector('[data-slot="dialog-content"]') !== null) return;
      const target = model.getFocusedPath() ?? data.selected ?? model.getSelectedPaths()[0] ?? undefined;
      if (target === undefined) return;
      if (startRenaming(target)) event.preventDefault();
    });

    // The pane header's Edit button opens the in-place editor for the open file.
    document.querySelector<HTMLButtonElement>("section.pane header.pane-head button.edit")?.addEventListener("click", () => {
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
  mountAside(data.aside, data.paths, data.query);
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