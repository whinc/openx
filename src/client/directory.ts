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
}

const data = (window as unknown as { __openxTree?: TreeData }).__openxTree;
if (data !== undefined) boot(data);
