import { t } from "../i18n.ts";

export function stripTrailingSlash(path: string): string {
  return path.replace(/\/+$/, "");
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
  const trail = folder
    .split("/")
    .filter((part) => part !== "")
    .map((part) => encodeURIComponent(part))
    .join("/");
  url.pathname = `/${entry}/${trail}/`;
  const query = url.searchParams.get("q");
  url.search = query === null || query === "" ? "" : "?q=" + encodeURIComponent(query);
  return url.toString();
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
