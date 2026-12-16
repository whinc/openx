// The only client code a directory page runs: it hydrates the tree the server
// rendered, fetches a folder's children when it is opened, and turns a file
// selection into the page's own URL. Nothing else on the page is interactive.

import { FileTree, type ContextMenuItem, type ContextMenuOpenContext } from "@pierre/trees";
import { treeSurface, writeTreeCSS } from "../tree-options.ts";
import { mountAside, type AsideData } from "./aside.ts";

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
}

interface ChildPage {
  paths: string[];
  unloadedDirectories: string[];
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
  const writeStatus = document.querySelector<HTMLElement>(".tree-write-status");
  const showWriteError = (message: string): void => {
    if (writeStatus === null) return;
    writeStatus.textContent = message;
    writeStatus.hidden = false;
  };
  const clearWriteError = (): void => {
    if (writeStatus === null) return;
    writeStatus.textContent = "";
    writeStatus.hidden = true;
  };
  /** Tells this page's change stream that a path came from its own action. */
  const markOwnChange = (entryRelPath: string): void => {
    const bridge = window as unknown as { __openxOwnChanges?: Record<string, number> };
    if (bridge.__openxOwnChanges === undefined) bridge.__openxOwnChanges = {};
    bridge.__openxOwnChanges[encodeRelPath(entryRelPath)] = Date.now() + 5000;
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
      try {
        model.add(treePath);
      } catch {
        // the loader may have brought it in already
      }
      // The acting tab selects the new row locally; opening a file waits for
      // the reader's next click, and inline rename arrives in a later ticket.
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
    } catch {
      showWriteError("Could not create the entry.");
    } finally {
      creating = false;
    }
  }
  const menuButton = (label: string, onPick: () => void): HTMLButtonElement => {
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("role", "menuitem");
    button.textContent = label;
    button.addEventListener("click", onPick);
    return button;
  };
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
    const pick = (kind: "file" | "dir") => () => {
      context.close({ restoreFocus: false });
      void createAt(parent, kind);
    };
    menu.append(menuButton("New file", pick("file")), menuButton("New folder", pick("dir")));
    wireMenuKeys(menu, () => context.close());
    const rect = context.anchorRect;
    const width = 164;
    const height = 78;
    const left = Math.max(4, Math.min(rect.left, window.innerWidth - width - 4));
    const top = Math.max(4, Math.min(rect.bottom + 2, window.innerHeight - height - 4));
    menu.style.left = left + "px";
    menu.style.top = top + "px";
    return menu;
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
          composition: {
            contextMenu: {
              enabled: true,
              triggerMode: "both" as const,
              buttonVisibility: "always" as const,
              render: renderRowMenu,
            },
          },
        }
      : {}),
    onSearchChange: (value) => applySearch(value ?? ""),
    onExpandedChange: (path, open) => {
      if (open) expanded.add(path);
      else expanded.delete(path);
      remember(storageKey, [...expanded]);
    },
    // A folder opens in place; a file is a page of its own, so selecting one
    // asks the daemon for the same URL with the file named.
    onSelectionChange: (paths) => {
      if (suppressSelection) return;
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
      // every path from the tree's root down.
      const page = (await response.json()) as ChildPage;
      for (const path of page.paths) known.add(directory + path);
      // Restored folders arrive after the first paint; the chosen row only
      // exists once they are in, so the reveal runs again after each load.
      if (data.selected !== null) requestAnimationFrame(() => reveal(data.selected!, false, 6));
      failedDirectory = null;
      folderRetry.hidden = true;
      return {
        paths: page.paths.map((path) => directory + path),
        unloadedDirectories: page.unloadedDirectories.map((path) => directory + path),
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
      menu.append(
        menuButton("New file", () => {
          closeBlankMenu();
          void createAt(parent, "file");
        }),
        menuButton("New folder", () => {
          closeBlankMenu();
          void createAt(parent, "dir");
        }),
      );
      menu.style.left = Math.max(4, Math.min(x, window.innerWidth - 164)) + "px";
      menu.style.top = Math.max(4, Math.min(y, window.innerHeight - 78)) + "px";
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