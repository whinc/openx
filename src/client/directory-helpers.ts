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

/** The page URL of a tree folder: its own directory page, filter kept and `?file=` dropped. */
export function directoryUrlFor(current: string, entry: string, pageDir: string, folder: string): string {
  const url = new URL(current);
  const base = pageDir === "" ? "" : pageDir + "/";
  const trail = folder
    .split("/")
    .map((part) => encodeURIComponent(part))
    .join("/");
  url.pathname = `/d/${entry}/${base}${trail}`;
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
