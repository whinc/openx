// The contract shared by the server, the SSR markup, the client bundle and the
// tests: the directory page's payload shape, path encoding and entry URLs.
// No Node imports and no DOM: the browser bundle builds from here too.

import type { Language } from "./language.ts";
import type { TreeViewState } from "./tree-prefs.ts";

export type EntryKind = "file" | "dir";

export interface TreeAsideData {
  empty: boolean;
  label: string;
  rootHref: string;
  paneName: string | null;
  writable?: boolean;
  entryKind?: EntryKind;
  gitignore?: boolean;
  hideHidden?: boolean;
  initialView?: TreeViewState;
  remembered?: boolean;
}

/** The window.__openxTree payload the server paints and the client hydrates. */
export interface TreeData {
  id: string;
  paths: string[];
  unloadedDirectories: string[];
  initialExpandedPaths: string[];
  initialSelectedPaths: string[];
  initialSearchQuery?: string;
  flattenEmptyDirectories: boolean;
  entry: string;
  /** The page's directory, entry-relative and already percent-encoded. */
  dir: string;
  rootPath: string;
  name: string;
  language: Language;
  selected: string | null;
  query: string | null;
  entryKind: EntryKind;
  gitignore: boolean;
  hideHidden: boolean;
  hiddenByDirectory: Record<string, number>;
  ignoredPaths?: string[];
  ignoredTarget: boolean;
  ignoredIsDir: boolean;
  aside: TreeAsideData;
  writable?: boolean;
  editable?: string[];
}

/** encodeURIComponent leaves these five bytes alone although RFC 3986 does not. */
export function encodeSegment(segment: string): string {
  return encodeURIComponent(segment).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
}

/** Percent-encodes every segment of a slash-separated path, keeping the separators. */
export function encodePath(path: string): string {
  return path.split("/").map(encodeSegment).join("/");
}

/** RFC 2396 encoding for freedesktop .trashinfo Path= values; keeps ! ' ( ) * readable. */
export function encodeLegacyPath(path: string): string {
  return path.split("/").map((part) => encodeURIComponent(part)).join("/");
}

/** The ?q= part of an entry URL: omitted for no query or an empty one. */
export function querySuffix(query: string | null | undefined): string {
  return query === null || query === undefined || query === "" ? "" : "?q=" + encodeURIComponent(query);
}

function cleanRel(rel: string): string {
  return rel.replace(/^\/+|\/+$/g, "");
}

/** /<id>/[<rel>/], always with a trailing slash. */
export function entryDirHref(id: string, rel = "", query: string | null = null): string {
  const clean = cleanRel(rel);
  return clean === "" ? `/${id}/${querySuffix(query)}` : `/${id}/${encodePath(clean)}/${querySuffix(query)}`;
}

/** /<id>/<rel>, never with a trailing slash. */
export function entryFileHref(id: string, rel: string, query: string | null = null): string {
  return `/${id}/${encodePath(cleanRel(rel))}${querySuffix(query)}`;
}

export function entryRootHref(id: string, query: string | null = null): string {
  return entryDirHref(id, "", query);
}

export interface PanePathParts {
  /** Ancestor directories in path order, each with its path relative to the root. */
  dirs: { name: string; rel: string }[];
  /** The trailing file or folder name, shown as the current item. */
  name: string;
}

/** Splits a relative path into the directory levels that link and the trailing name. */
export function panePathParts(value: string): PanePathParts {
  if (value === "/") return { dirs: [], name: "/" };
  const trailing = value.endsWith("/");
  const clean = trailing ? value.slice(0, -1) : value;
  const names = clean.split("/");
  const name = names.pop() ?? "";
  let rel = "";
  const dirs = names.map((part) => {
    rel = rel === "" ? part : `${rel}/${part}`;
    return { name: part, rel };
  });
  return { dirs, name: name + (trailing ? "/" : "") };
}

/** The origin followed by an entry href and the token query parameter. */
export function withToken(origin: string, href: string, token: string): string {
  return `${origin}${href}${href.includes("?") ? "&" : "?"}token=${token}`;
}
