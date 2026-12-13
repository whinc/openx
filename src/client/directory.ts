// The only client code a directory page runs: it hydrates the tree the server
// rendered, fetches a folder's children when it is opened, and turns a file
// selection into the page's own URL. Nothing else on the page is interactive.

import { FileTree } from "@pierre/trees";
import { treeSurface } from "../tree-options.ts";

interface TreeData {
  id: string;
  paths: string[];
  unloadedDirectories: string[];
  initialExpandedPaths: string[];
  initialSelectedPaths: string[];
  entry: string;
  /** The page's directory, entry-relative and already percent-encoded. */
  dir: string;
  selected: string | null;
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

/** The page's own URL for a file, with the slashes left readable. */
function urlFor(file: string): string {
  const url = new URL(window.location.href);
  url.search = "?file=" + segment(file);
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
  const noMatch = document.querySelector<HTMLElement>(".tree-nomatch");
  let findTimer: ReturnType<typeof setTimeout> | undefined;
  const expanded = new Set<string>(data.initialExpandedPaths);
  for (const path of remembered(storageKey)) expanded.add(path);
  const model = new FileTree({
    id: data.id,
    paths: data.paths,
    unloadedDirectories: data.unloadedDirectories,
    initialExpandedPaths: [...expanded],
    initialSelectedPaths: data.initialSelectedPaths,
    ...treeSurface(),
    onSearchChange: (value) => {
      const query = (value ?? "").trim();
      // A filter that finds nothing would otherwise leave the unfiltered list
      // on screen and contradict its own message, so the list steps aside.
      const show = (hit: boolean): void => {
        if (noMatch !== null) {
          noMatch.hidden = hit;
          if (!hit) noMatch.textContent = `No files match “${value}”.`;
        }
        // Only the rows are hidden: the filter box itself must survive a query
        // that found nothing, or the reader cannot edit or clear it.
        host.toggleAttribute("data-nomatches", !hit);
        treeHost?.toggleAttribute("data-nomatches", !hit);
      };
      if (query === "") {
        show(true);
        return;
      }
      const local = [...known].some((path) => {
        const name = path.split("/").filter(Boolean).pop() ?? "";
        return name.toLowerCase().includes(query.toLowerCase());
      });
      show(local);
      if (query.length < 2) return;
      // The tree only filters what it has loaded; ask the daemon for names
      // further down, then hand it the paths so the filter can find them.
      clearTimeout(findTimer);
      findTimer = setTimeout(() => {
        const trail = data.dir === "" ? "" : data.dir + "/";
        void fetch(`/__tree/${data.entry}/${trail}?q=${encodeURIComponent(query)}`)
          .then((response) => (response.ok ? (response.json() as Promise<{ paths: string[] }>) : { paths: [] }))
          .then((page) => {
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
          .catch(() => {});
      }, 180);
    },
    onExpandedChange: (path, open) => {
      if (open) expanded.add(path);
      else expanded.delete(path);
      remember(storageKey, [...expanded]);
    },
    // A folder opens in place; a file is a page of its own, so selecting one
    // asks the daemon for the same URL with the file named.
    onSelectionChange: (paths) => {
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
  model.loadOnExpand(async (directory, { signal }) => {
    const trail = data.dir === "" ? "" : data.dir + "/";
    const response = await fetch(`/__tree/${data.entry}/${trail}${segment(directory)}`, { signal });
    if (!response.ok) throw new Error(`listing failed with ${response.status}`);
    // The daemon answers with the directory's own children; the model wants
    // every path from the tree's root down.
    const page = (await response.json()) as ChildPage;
    for (const path of page.paths) known.add(directory + path);
    // Restored folders arrive after the first paint; the chosen row only
    // exists once they are in, so the reveal runs again after each load.
    if (data.selected !== null) requestAnimationFrame(() => reveal(data.selected!, false, 6));
    return {
      paths: page.paths.map((path) => directory + path),
      unloadedDirectories: page.unloadedDirectories.map((path) => directory + path),
    };
  });
  model.hydrate({ fileTreeContainer: host });
  // The tree renders its own role inside the shadow root and takes no name
  // from the host, so it is named once it exists.
  host.shadowRoot?.querySelector('[role="tree"]')?.setAttribute("aria-label", `Files in ${data.dir || "this directory"}`);

  const rowPath = (event: Event): string | null => {
    for (const node of event.composedPath()) {
      const element = node as HTMLElement;
      if (typeof element?.getAttribute !== "function") continue;
      const path = element.getAttribute("data-item-path");
      if (path !== null) return path;
    }
    return null;
  };

  // A modified click is the reader asking for a second tab, the way every link
  // on the web works; the tree's rows are buttons, so it is served here.
  host.addEventListener(
    "pointerdown",
    (event) => {
      if (!(event.metaKey || event.ctrlKey || event.shiftKey || event.button === 1)) return;
      const path = rowPath(event);
      if (path === null || path.endsWith("/")) return;
      event.preventDefault();
      event.stopPropagation();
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
        if (rect.bottom > box.bottom - 2) scroller.scrollTop += rect.bottom - box.bottom + 8;
        else if (rect.top < box.top + 2) scroller.scrollTop -= box.top - rect.top + 8;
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
if (data !== undefined) boot(data);
