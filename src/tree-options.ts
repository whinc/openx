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
  // The tree hands this a flat list, not one level at a time, so the comparison
  // is per path segment: a folder has to sit immediately before its contents,
  // or sorting by basename alone would pull every subfolder up to the top and
  // put "tree/data/" above the folder that holds it.
  const a = left.segments;
  const b = right.segments;
  const shared = Math.min(a.length, b.length);
  for (let index = 0; index < shared; index++) {
    const aName = a[index]!;
    const bName = b[index]!;
    // The last segment is the entry itself; anything before it is a folder.
    const aDirectory = index < a.length - 1 ? true : left.isDirectory;
    const bDirectory = index < b.length - 1 ? true : right.isDirectory;
    if (aDirectory !== bDirectory) return aDirectory ? -1 : 1;
    // Hidden entries keep a directory's first screen for the things that were
    // meant to be seen; a repository root is otherwise five dotfolders.
    const aHidden = aName.startsWith(".");
    const bHidden = bName.startsWith(".");
    if (aHidden !== bHidden) return aHidden ? 1 : -1;
    if (aName !== bName) return aName < bName ? -1 : 1;
  }
  // One path ends inside the other: the folder comes before what it holds.
  return a.length - b.length;
}

/** What both sides pass: one filter box, one order, readable labels. */
export function treeSurface(): {
  search: boolean;
  searchBlurBehavior: "keep";
  fileTreeSearchMode: "hide-non-matches";
  labels: { searchPlaceholder: string; searchAriaLabel: string; folderLoadError: string };
  sort: typeof comparePaths;
  itemHeight: number;
  initialVisibleRowCount: number;
  stickyFolders: boolean;
  unsafeCSS: string;
} {
  // A thumb on a phone needs 44px rows; a mouse keeps the denser desktop list.
  // The server preloads 34 and hydration raises it on coarse pointers.
  const coarse =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(pointer: coarse)").matches;
  return {
    search: true,
    // Clicking a file used to blur the filter and close it, which emptied the
    // query the address had just recorded: opening a file from a narrowed list
    // reopened the whole folder. The filter stays active until it is cleared.
    searchBlurBehavior: "keep",
    fileTreeSearchMode: "hide-non-matches",
    // The library keeps every row when a query matches nothing, which reads as
    // "the filter is broken". The page knows better and marks the host.
    // Rows only: the filter box lives in the same tree, and a reader with no
    // matches still has to be able to edit or clear the query.
    unsafeCSS:
      ':host([data-nomatches]) [role="treeitem"] { display: none; }' +
      // Six saturated file colours per screen competed with the one row that
      // matters (the selected one). The column's job is names, so the types
      // keep their shape and lose their hue.
      '[role="treeitem"] img, [role="treeitem"] svg { filter: grayscale(1); opacity: .8; }' +
      // the library's placeholder is #9b9b9e, 2.6:1 on the field's own grey:
      // the one hint the filter has was nearly invisible, and it must follow the theme
      'input::placeholder { color: var(--muted); opacity: 1; }' +
      // the filter is the one tap target the library owns; thumbs need it taller
      '@media (pointer: coarse) { input { min-height: 44px; } }',
    // It matches folders too, so "files" would be a promise the list cannot keep.
    labels: { searchPlaceholder: "Filter names", searchAriaLabel: "Filter names", folderLoadError: "Couldn't open" },
    sort: comparePaths,
    // 34 keeps the list dense on a desk; a coarse pointer gets 44px rows so a
    // thumb does not land on the neighbour.
    itemHeight: coarse ? 44 : 34,
    initialVisibleRowCount: 12,
    // Folders stay where the sort put them. Pinning the open ones to the top
    // (stickyFolders) buys a visible address for a deep file but breaks the
    // order the reader is scanning: "screenshots" jumps below "tree/" only
    // because a file inside "tree/" is selected. The reveal scrolls instead.
    stickyFolders: false,
  };
}

/**
 * Extra shadow-root rules for a writable tree's row menu. Only passed to the
 * client model when the page is writable, so read-only pages carry no write
 * styling or hooks.
 */
export function writeTreeCSS(): string {
  return (
    '.openx-tree-menu { position: fixed; z-index: 1000; display: flex; flex-direction: column;' +
    ' min-width: 150px; padding: 4px; border: 1px solid var(--line-strong, #d4d4d4);' +
    ' border-radius: 6px; background: var(--card, #fff); color: var(--text, #171717);' +
    ' box-shadow: 0 18px 40px -20px rgba(0, 0, 0, .45); font: inherit; }' +
    '.openx-tree-menu button { display: block; width: 100%; padding: 6px 10px; border: 0;' +
    ' border-radius: 4px; background: none; color: inherit; text-align: left; font: inherit;' +
    ' cursor: pointer; }' +
    '.openx-tree-menu button:hover, .openx-tree-menu button:focus-visible {' +
    ' background: var(--hover, #eef1f4); outline: none; }' +
    '.openx-tree-menu hr { border: 0; border-top: 1px solid var(--line, #e5e5e5); margin: 4px 2px; }' +
    '[data-item-drag-target="true"] { outline: 2px solid var(--focus, #a3a3a3); outline-offset: -2px; }' +
    '[role="treeitem"][draggable="true"] { cursor: grab; }'
  );
}
