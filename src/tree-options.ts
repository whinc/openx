// Tree options the server preload and the client hydration must share, so the
// first paint and the live tree agree on order, search and labels. No Node
// imports: the browser bundle builds from here too.

import type { FileTreeSortEntry } from "@pierre/trees";

/**
 * The order the daemon lists a directory in: folders first, then names by
 * code point. The tree's default collation renumbers dotted and numbered names,
 * so a directory would read in one order and behave in another.
 */
export function comparePaths(left: FileTreeSortEntry, right: FileTreeSortEntry): number {
  if (left.isDirectory !== right.isDirectory) return left.isDirectory ? -1 : 1;
  // Hidden entries keep a directory's first screen for the things that were
  // meant to be seen; a repository root is otherwise five dotfolders.
  const leftHidden = left.basename.startsWith(".");
  const rightHidden = right.basename.startsWith(".");
  if (leftHidden !== rightHidden) return leftHidden ? 1 : -1;
  return left.basename < right.basename ? -1 : left.basename > right.basename ? 1 : 0;
}

/** What both sides pass: one filter box, one order, readable labels. */
export function treeSurface(): {
  search: boolean;
  fileTreeSearchMode: "hide-non-matches";
  labels: { searchPlaceholder: string; searchAriaLabel: string };
  sort: typeof comparePaths;
  initialVisibleRowCount: number;
  stickyFolders: boolean;
  unsafeCSS: string;
} {
  return {
    search: true,
    fileTreeSearchMode: "hide-non-matches",
    // The library keeps every row when a query matches nothing, which reads as
    // "the filter is broken". The page knows better and marks the host.
    // Rows only: the filter box lives in the same tree, and a reader with no
    // matches still has to be able to edit or clear the query.
    unsafeCSS: ':host([data-nomatches]) [role="treeitem"] { display: none; }',
    labels: { searchPlaceholder: "Filter files", searchAriaLabel: "Filter files" },
    sort: comparePaths,
    initialVisibleRowCount: 12,
    // A deep selection can scroll its parents out of view; the open folder
    // stays pinned at the top so the row still has a visible address.
    stickyFolders: true,
  };
}
