// The only client code a directory page runs: it hydrates the tree the server
// rendered, fetches a folder's children when it is opened, and turns a file
// selection into the page's own URL. Nothing else on the page is interactive.

import { FileTree } from "@pierre/trees";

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

function segment(path: string): string {
  return path
    .split("/")
    .map((part) => encodeURIComponent(part))
    .join("/");
}

function boot(data: TreeData): void {
  const host = document.querySelector<HTMLElement>("file-tree-container");
  if (host === null) return;
  const model = new FileTree({
    id: data.id,
    paths: data.paths,
    unloadedDirectories: data.unloadedDirectories,
    initialExpandedPaths: data.initialExpandedPaths,
    initialSelectedPaths: data.initialSelectedPaths,
    // A folder opens in place; a file is a page of its own, so selecting one
    // asks the daemon for the same URL with the file named.
    onSelectionChange: (paths) => {
      const file = paths.find((path) => !path.endsWith("/"));
      if (file === undefined || file === data.selected) return;
      const url = new URL(window.location.href);
      url.searchParams.set("file", file);
      // The next page opens with the tree focused, so arrow keys keep walking
      // the directory instead of falling back to the browser's scrolling.
      try {
        sessionStorage.setItem(FOCUS_KEY, "1");
      } catch {
        // a reader with storage disabled simply lands on the page unfocused
      }
      window.location.assign(url.toString());
    },
  });
  model.loadOnExpand(async (directory, { signal }) => {
    const trail = data.dir === "" ? "" : data.dir + "/";
    const response = await fetch(`/__tree/${data.entry}/${trail}${segment(directory)}`, { signal });
    if (!response.ok) throw new Error(`listing failed with ${response.status}`);
    // The daemon answers with the directory's own children; the model wants
    // every path from the tree's root down.
    const page = (await response.json()) as ChildPage;
    return {
      paths: page.paths.map((path) => directory + path),
      unloadedDirectories: page.unloadedDirectories.map((path) => directory + path),
    };
  });
  model.hydrate({ fileTreeContainer: host });
  // A long directory can put the chosen file below the fold; the row it
  // highlights should be the one the reader is looking at. The view measures
  // itself on the next frame, so the scroll waits for it.
  if (data.selected !== null) {
    let fromTree = false;
    try {
      fromTree = sessionStorage.getItem(FOCUS_KEY) === "1";
      sessionStorage.removeItem(FOCUS_KEY);
    } catch {
      // no storage, no remembered focus
    }
    requestAnimationFrame(() => {
      model.scrollToPath(data.selected!, { focus: fromTree, offset: fromTree ? "center" : "nearest" });
      // Focus the row itself once the view has scrolled it in, so a reader who
      // arrived with the arrow keys can keep using them.
      if (fromTree) {
        requestAnimationFrame(() => {
          host.shadowRoot?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
        });
      }
    });
  }
}

const data = (window as unknown as { __openxTree?: TreeData }).__openxTree;
if (data !== undefined) boot(data);
