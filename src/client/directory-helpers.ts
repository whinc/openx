import { entryDirHref, panePathParts } from "../browser-contract.ts";
import { t } from "../i18n.ts";

export function stripTrailingSlash(path: string): string {
  return path.replace(/\/+$/, "");
}

/** The tree directory holding `path`; the root is "". */
export function parentTreeDir(path: string): string {
  const bare = stripTrailingSlash(path);
  const cut = bare.lastIndexOf("/");
  return cut === -1 ? "" : path.slice(0, cut + 1);
}

/**
 * The hidden count for one listed directory after the kept selected rows the
 * server did not apply: kept rows the page does not show are subtracted once.
 */
export function hiddenAfterKeep(
  prefix: string,
  page: { paths: string[]; unloaded: string[]; hidden: number },
  kept: Iterable<string>,
): number {
  const shown = new Set(page.paths);
  let keptHidden = 0;
  for (const path of kept) {
    if (parentTreeDir(path) !== prefix) continue;
    const leaf = path.slice(prefix.length);
    if (!shown.has(leaf) && !page.unloaded.includes(leaf)) keptHidden += 1;
  }
  return Math.max(0, page.hidden - keptHidden);
}

export function joinRel(...parts: string[]): string {
  return parts
    .flatMap((part) => part.split("/"))
    .filter(Boolean)
    .join("/");
}

/** The directory URL of a tree folder under the entry root, filter kept. */
export function directoryUrlFor(current: string, entry: string, folder: string): string {
  const url = new URL(current);
  const query = url.searchParams.get("q");
  return new URL(entryDirHref(entry, folder, query), url.origin).toString();
}

/** The pane path's folder links, each keeping the filter; the trailing name stays current. */
export function panePathLinks(current: string, entry: string, path: string) {
  const { dirs, name } = panePathParts(path);
  return {
    name,
    links: dirs.map((dir) => ({
      text: `${dir.name}/`,
      href: directoryUrlFor(current, entry, dir.rel),
      label: `${dir.rel}/ · ${t("shelf.backToFolder")}`,
    })),
  };
}

/** Tree-relative path for a served-root-relative path, or null when outside the page's folder. */
export function relativeToPage(servedPath: string, pageDir: string): string | null {
  if (pageDir === "") return servedPath;
  const prefix = pageDir + "/";
  return servedPath.startsWith(prefix) ? servedPath.slice(prefix.length) : null;
}

export function remapTreePath(
  path: string,
  sourceCanonical: string,
  destinationCanonical: string,
  isFolder: boolean,
): string {
  if (isFolder) {
    return path === sourceCanonical || path.startsWith(sourceCanonical)
      ? destinationCanonical + path.slice(sourceCanonical.length)
      : path;
  }
  return path === sourceCanonical ? destinationCanonical : path;
}

export function remapSelectedPath(
  selected: string | null,
  sourcePublic: string,
  destinationPublic: string,
  isFolder: boolean,
): string | null {
  if (selected === null) return null;
  if (isFolder && (selected === sourcePublic || selected.startsWith(sourcePublic + "/"))) {
    return destinationPublic + selected.slice(sourcePublic.length);
  }
  if (!isFolder && selected === sourcePublic) return destinationPublic;
  return null;
}

export function remapEditableForDuplicate(
  editable: Iterable<string>,
  sourceTreePath: string,
  destinationTreePath: string,
  isFolder: boolean,
  sourceEditable: boolean,
): string[] {
  if (!isFolder) return sourceEditable ? [destinationTreePath] : [];
  const sourcePrefix = sourceTreePath.endsWith("/") ? sourceTreePath : sourceTreePath + "/";
  const destinationPrefix = destinationTreePath.endsWith("/") ? destinationTreePath : destinationTreePath + "/";
  const additions: string[] = [];
  for (const path of editable) {
    if (path !== sourcePrefix && path.startsWith(sourcePrefix)) {
      additions.push(destinationPrefix + path.slice(sourcePrefix.length));
    }
  }
  return additions;
}

/** Whether a click in a tree row belongs to the folder name link rather than a row control. */
export function isFolderLinkClick(source: { closest?: (selector: string) => unknown } | null | undefined): boolean {
  if (source?.closest == null) return false;
  if (source.closest("input, textarea, [contenteditable]") != null) return false;
  return source.closest("[data-truncate-container], [data-item-flattened-path]") != null;
}

export interface ChildLoadPartition {
  /** Direct children the tree's lazy loader accepts. */
  paths: string[];
  /** Unloaded direct children that travel back in the loader's page. */
  unloadedDirectories: string[];
  /** Terminal folders of compacted chains for the model to add itself. */
  chained: { path: string; unloaded: boolean }[];
}

/**
 * The tree's lazy loader accepts only direct children of the folder being
 * opened, while a compacted chain arrives nested (a/, a/b/). Keep direct
 * children for the loader return and hand back terminal chain folders so the
 * model can add them and still compact the chain into one row.
 */
export function partitionChildLoad(
  directory: string,
  paths: string[],
  unloadedDirectories: string[],
  missing: Set<string>,
): ChildLoadPartition {
  const full = paths.map((path) => directory + path);
  const unloaded = new Set(unloadedDirectories.map((path) => directory + path));
  const intermediate = new Set(
    full.filter((path) => path.endsWith("/") && full.some((other) => other !== path && other.startsWith(path))),
  );
  const direct: string[] = [];
  const directUnloaded: string[] = [];
  const chained: { path: string; unloaded: boolean }[] = [];
  for (const path of full) {
    if (!missing.has(path) || intermediate.has(path)) continue;
    const bare = path.slice(directory.length).replace(/\/$/, "");
    if (bare.includes("/")) chained.push({ path, unloaded: unloaded.has(path) });
    else {
      direct.push(path);
      if (unloaded.has(path)) directUnloaded.push(path);
    }
  }
  return { paths: direct, unloadedDirectories: directUnloaded, chained };
}

export interface SelectedReveal {
  /** True while the selected row still needs its one reveal on arrival. */
  needed(): boolean;
  /** Records that a reveal found the selected row on screen. */
  mark(path: string | null): void;
}

/**
 * The chosen row is revealed once on arrival; later folder loads must not
 * scroll the reader back to it while they are browsing elsewhere in the tree.
 */
export function createSelectedReveal(selected: string | null): SelectedReveal {
  let revealed = false;
  return {
    needed: () => selected !== null && !revealed,
    mark: (path) => {
      if (path !== null && path === selected) revealed = true;
    },
  };
}

export function movePathProblem(raw: string, ask: { source: string; isFolder: boolean }): string {
  if (raw === "") return "";
  if (raw.startsWith("/") || raw.includes("\\") || raw.includes("\u0000")) {
    return t("move.problem.relative");
  }
  const trimmed = raw.replace(/\/+$/, "");
  if (trimmed === "") return t("move.problem.relative");
  const parts = trimmed.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) {
    return t("move.problem.segments");
  }
  if (ask.isFolder && (trimmed === ask.source || trimmed.startsWith(ask.source + "/"))) {
    return t("move.problem.self");
  }
  return "";
}
