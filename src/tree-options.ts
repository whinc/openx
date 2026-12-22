// Tree options the server preload and the client hydration must share, so the
// first paint and the live tree agree on order, search and labels. No Node
// imports: the browser bundle builds from here too.

import type { FileTreeRowAttributes, FileTreeSortEntry, FileTreeVisibleRow } from "@pierre/trees";
import { t } from "./i18n.ts";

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

/** Options shared by the server preload and the client hydration for one tree. */
export function treeOptions(
  paths: string[],
  unloaded: string[],
  expanded: string[],
  selected: string | null,
  query: string | null,
) {
  return {
    id: "openx-tree",
    paths,
    unloadedDirectories: unloaded,
    initialExpandedPaths: expanded,
    initialSelectedPaths: selected === null ? [] : [selected],
    // The filter lives in the address too, so opening a file keeps the list
    // the reader had narrowed it to.
    initialSearchQuery: query ?? undefined,
    // A chain of folders holding only one child folder each (a/, a/b/, a/b/c/)
    // reads as one row, the way VS Code compacts single-child folders.
    flattenEmptyDirectories: true,
  };
}

/** What both sides pass: one filter box, one order, readable labels. */
export function treeSurface(folderLinks = true, ignored?: ReadonlySet<string>): {
  search: boolean;
  searchBlurBehavior: "keep";
  fileTreeSearchMode: "hide-non-matches";
  labels: { searchPlaceholder: string; searchAriaLabel: string; folderLoadError: string };
  sort: typeof comparePaths;
  getRowAttributes: (row: FileTreeVisibleRow) => FileTreeRowAttributes | null | undefined;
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
      '[role="treeitem"][data-ignored="true"] [data-item-section="content"] { color: var(--muted); opacity: .72; }' +
      '[role="treeitem"][data-ignored="true"] [data-item-section="icon"] { opacity: .45; }' +
      // A folder's name is a link to its own directory page; the chevron and
      // the row around it keep the expand behaviour. It reads as a normal row
      // until hovered or focused, then takes the accent colour and underline.
      (folderLinks
        ? '[data-item-type="folder"] [data-item-section="content"] [data-truncate-container]:hover,' +
          '[data-item-type="folder"] [data-item-section="content"] [data-item-flattened-path]:hover,' +
          '[data-item-type="folder"]:focus-visible [data-item-section="content"] [data-truncate-container],' +
          '[data-item-type="folder"]:focus-visible [data-item-section="content"] [data-item-flattened-path] { color: var(--accent); text-decoration: underline; text-underline-offset: 2px; }'
        : "") +
      // the library's placeholder is #9b9b9e, 2.6:1 on the field's own grey:
      // the one hint the filter has was nearly invisible, and it must follow the theme
      'input::placeholder { color: var(--muted); opacity: 1; }' +
      // the filter is the one tap target the library owns; thumbs need it taller
      '@media (pointer: coarse) { input { min-height: 44px; } }',
    // It matches folders too, so "files" would be a promise the list cannot keep.
    labels: {
      searchPlaceholder: t("tree.filterPlaceholder"),
      searchAriaLabel: t("tree.filterPlaceholder"),
      folderLoadError: t("tree.folderLoadError"),
    },
    sort: comparePaths,
    // Rows matched by a .gitignore rule read as de-emphasised, like an
    // editor's explorer, without hiding them from the list.
    getRowAttributes: (row) => (ignored?.has(row.path) ? { "data-ignored": "true" } : undefined),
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
    '[data-item-drag-target="true"] { outline: 2px solid var(--focus, #a3a3a3); outline-offset: -2px; }' +
    '[role="treeitem"][draggable="true"] { cursor: grab; }'
  );
}