// The directory page's data: what its tree shows on first paint, and what an
// expanded folder asks for. Paths are relative to the page's directory and a
// directory ends in "/", which is the shape the tree model takes.

import { opendirSync, readdirSync, realpathSync, statSync } from "node:fs";
import type { Dirent } from "node:fs";
import { join, relative, sep } from "node:path";
import { GitIgnore } from "./gitignore.ts";
import { insideRoot as withinRoot } from "./shared.ts";

export interface TreeListOptions {
  /** The root a .gitignore rule set belongs to; defaults to the listed directory. */
  root?: string;
  /** Hide entries matched by .gitignore rules under the root. */
  gitignore?: boolean;
  /** Hide dotfiles and dotfolders in addition to the fixed VCS/OS metadata exclusions. */
  hideHidden?: boolean;
  /** Collect ignored visible paths for muted rows; callers that only need paths can turn it off. */
  trackIgnored?: boolean;
  /** The listed directory's path relative to root, when the caller already knows it. */
  base?: string;
  /** Follow single-folder chains so the tree can compact them into one row; off for plain listings. */
  compactChains?: boolean;
}

/** Version-control and OS metadata hidden like a file browser's built-in excludes. */
const ALWAYS_HIDDEN = new Set([".git", ".svn", ".hg", ".DS_Store", "Thumbs.db"]);

function entryHidden(name: string, hideHidden: boolean): boolean {
  return ALWAYS_HIDDEN.has(name) || (hideHidden && name.startsWith("."));
}

function ignoreBase(root: string, dir: string): string {
  let rel = relative(root, dir);
  if (rel === ".." || rel.startsWith(".." + sep)) {
    try {
      rel = relative(realpathSync(root), realpathSync(dir));
    } catch {
      rel = "";
    }
  }
  rel = rel.split(sep).join("/");
  return rel === "" || rel === "." ? "" : rel + "/";
}

export interface TreeListing {
  /** The listed entries plus the chain down to the selected file. */
  paths: string[];
  /** Known directories whose children are not listed yet. */
  unloaded: string[];
  /** The selected file's ancestors: open on first paint. */
  expanded: string[];
  /** Hidden direct entries per listed directory, for the filter count notice. */
  hiddenByDirectory: Record<string, number>;
  /** Visible entries matched by a .gitignore rule, for the muted row style. */
  ignored: string[];
}

function byName(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Directories first, then names, both in the tree's own natural order. */
function order(a: { name: string; dir: boolean }, b: { name: string; dir: boolean }): number {
  if (a.dir !== b.dir) return a.dir ? -1 : 1;
  // Hidden entries last, matching the tree's own order.
  const aHidden = a.name.startsWith(".");
  const bHidden = b.name.startsWith(".");
  if (aHidden !== bHidden) return aHidden ? 1 : -1;
  return byName(a.name, b.name);
}

/**
 * One entry as the tree shows it: a symlink whose target leaves the served root
 * is skipped the way resolvePath refuses it on open; a broken link is skipped too.
 */
function visibleEntry(
  dir: string,
  entry: Dirent,
  rootReal: string,
): { name: string; dir: boolean } | null {
  if (!entry.isSymbolicLink()) return { name: entry.name, dir: entry.isDirectory() };
  let real: string;
  try {
    real = realpathSync(join(dir, entry.name));
  } catch {
    return null;
  }
  if (!withinRoot(rootReal, real)) return null;
  try {
    return { name: entry.name, dir: statSync(real).isDirectory() };
  } catch {
    return null;
  }
}

function readLevel(dir: string, rootReal: string): { name: string; dir: boolean }[] {
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const visible: { name: string; dir: boolean }[] = [];
  for (const entry of entries) {
    const item = visibleEntry(dir, entry, rootReal);
    if (item !== null) visible.push(item);
  }
  return visible.sort(order);
}

/** "a/b/c.md" -> ["a/", "a/b/"]: every directory above the file. */
export function ancestors(rel: string): string[] {
  const parts = rel.split("/").filter(Boolean);
  const chain: string[] = [];
  for (let index = 1; index < parts.length; index++) chain.push(parts.slice(0, index).join("/") + "/");
  return chain;
}

interface VisibleEntry {
  name: string;
  dir: boolean;
  rel: string;
  ignored: boolean;
}

function visibleChildren(
  dir: string,
  prefix: string,
  base: string,
  rootReal: string,
  rules: GitIgnore | null,
  keep: ((path: string) => boolean) | undefined,
  hideHidden: boolean,
  hideIgnored: boolean,
  stats?: { hidden: number },
): VisibleEntry[] {
  const children: VisibleEntry[] = [];
  for (const entry of readLevel(dir, rootReal)) {
    const rel = prefix + entry.name + (entry.dir ? "/" : "");
    const ignored = rules !== null && rules.ignores(base + entry.name, entry.dir);
    if (keep?.(rel) !== true) {
      if (ALWAYS_HIDDEN.has(entry.name)) continue;
      if ((hideHidden && entry.name.startsWith(".")) || (hideIgnored && ignored)) {
        if (stats !== undefined) stats.hidden += 1;
        continue;
      }
    }
    children.push({ name: entry.name, dir: entry.dir, rel, ignored });
  }
  return children;
}

/**
 * The one visible child of `dir` when it is a directory, or null. Stops at a
 * second visible entry: only a folder whose sole visible child is another
 * folder is part of a compact chain.
 */
function singleDirectoryChild(
  dir: string,
  prefix: string,
  base: string,
  rootReal: string,
  rules: GitIgnore | null,
  keep: ((path: string) => boolean) | undefined,
  hideHidden: boolean,
  hideIgnored: boolean,
): { name: string; rel: string; ignored: boolean } | null {
  let handle: ReturnType<typeof opendirSync> | null = null;
  let only: VisibleEntry | null = null;
  try {
    handle = opendirSync(dir);
    // Stop at the first entry that rules out a chain: reading a large folder
    // to the end just to learn it has a sibling would scan it on every open.
    for (let entry = handle.readSync(); entry !== null; entry = handle.readSync()) {
      const visible = visibleEntry(dir, entry, rootReal);
      if (visible === null) continue;
      const childDir = visible.dir;
      const rel = prefix + entry.name + (childDir ? "/" : "");
      const ignored = rules !== null && rules.ignores(base + entry.name, childDir);
      if (keep?.(rel) !== true) {
        if (entryHidden(entry.name, hideHidden)) continue;
        if (hideIgnored && ignored) continue;
      }
      if (!childDir || only !== null) return null;
      only = { name: entry.name, dir: childDir, rel, ignored };
    }
  } catch {
    return null;
  } finally {
    try {
      handle?.closeSync();
    } catch {
      // a failed close must not mask the listing result
    }
  }
  return only !== null && only.dir ? { name: only.name, rel: only.rel, ignored: only.ignored } : null;
}

/**
 * One level under `prefix`, as the tree names it, plus the chains of folders
 * below each folder that holds only one folder itself. Those chain paths let
 * the tree compact a/, a/b/, a/b/c/ into one `a/b/c` row instead of making the
 * reader open every level; only the chain's last folder lacks its children.
 */
export function childListing(
  dir: string,
  prefix: string,
  options: TreeListOptions & { keep?: (path: string) => boolean } = {},
): { paths: string[]; unloaded: string[]; hidden: number; ignored: string[] } {
  const paths: string[] = [];
  const ignored: string[] = [];
  const unloaded = new Set<string>();
  const root = options.root ?? dir;
  const hideHidden = options.hideHidden === true;
  const hideIgnored = options.gitignore === true;
  const rules = hideIgnored || options.trackIgnored !== false ? new GitIgnore(root) : null;
  const base = rules === null ? "" : (options.base ?? ignoreBase(root, dir));
  let rootReal = root;
  try {
    rootReal = realpathSync(root);
  } catch {
    // an unreadable root simply prevents descent below it
  }
  const insideRoot = (real: string): boolean => withinRoot(rootReal, real);
  const followChain = (startAbs: string, startRel: string, startBase: string): void => {
    let abs = startAbs;
    let rel = startRel;
    let levelBase = startBase;
    const visited = new Set<string>();
    while (true) {
      let real: string;
      try {
        real = realpathSync(abs);
      } catch {
        return;
      }
      if (!insideRoot(real) || visited.has(real)) return;
      visited.add(real);
      const next = singleDirectoryChild(
        abs,
        rel,
        levelBase,
        rootReal,
        rules,
        options.keep,
        hideHidden,
        hideIgnored,
      );
      if (next === null) return;
      const childAbs = join(abs, next.name);
      let childReal: string;
      try {
        childReal = realpathSync(childAbs);
      } catch {
        return;
      }
      if (!insideRoot(childReal) || visited.has(childReal)) return;
      // The current folder's only child is now listed, so it is loaded; the
      // child takes its place as the terminal folder whose children are not.
      unloaded.delete(rel);
      paths.push(next.rel);
      if (next.ignored) ignored.push(next.rel);
      unloaded.add(next.rel);
      abs = childAbs;
      rel = next.rel;
      levelBase += next.name + "/";
    }
  };
  const stats = { hidden: 0 };
  for (const child of visibleChildren(
    dir,
    prefix,
    base,
    rootReal,
    rules,
    options.keep,
    hideHidden,
    hideIgnored,
    stats,
  )) {
    paths.push(child.rel);
    if (child.ignored) ignored.push(child.rel);
    if (!child.dir) continue;
    unloaded.add(child.rel);
    if (options.compactChains !== false) followChain(join(dir, child.name), child.rel, base + child.name + "/");
  }
  return { paths, unloaded: [...unloaded], hidden: stats.hidden, ignored };
}

/**
 * The first paint: the page's own directory, plus the levels leading to the
 * selected file so the tree can show it selected. Every directory not opened
 * along the way is marked unloaded, so expanding it fetches its children.
 */
export function treeListing(dir: string, selected: string | null, options: TreeListOptions = {}): TreeListing {
  // The caller may hand over a path that goes through a symlink (a temp
  // directory on macOS does); the ancestor check compares real paths.
  let base = dir;
  try {
    base = realpathSync(dir);
  } catch {
    // an unreadable directory simply lists nothing
  }
  const paths: string[] = [];
  const seen = new Set<string>();
  const unloaded = new Set<string>();
  const expanded: string[] = [];
  const loaded = new Set<string>();
  const hiddenByDirectory: Record<string, number> = {};
  const ignored = new Set<string>();
  const root = options.root ?? dir;
  const keep = new Set<string>();
  if (selected !== null) {
    keep.add(selected);
    for (const rel of ancestors(selected)) keep.add(rel);
  }
  const add = (absolute: string, prefix: string): void => {
    const level = childListing(absolute, prefix, {
      ...options,
      root,
      base: ignoreBase(root, absolute),
      keep: (path) => keep.has(path),
    });
    // A chain listing can already carry a level an ancestor listing repeats.
    for (const path of level.paths) {
      if (seen.has(path)) continue;
      seen.add(path);
      paths.push(path);
    }
    for (const path of level.ignored) ignored.add(path);
    for (const path of level.unloaded) unloaded.add(path);
    hiddenByDirectory[prefix] = level.hidden;
    loaded.add(prefix);
  };

  add(dir, "");
  for (const rel of selected === null ? [] : ancestors(selected)) {
    // A path the request named but the disk no longer has is not opened.
    let absolute: string;
    try {
      absolute = realpathSync(join(dir, rel));
    } catch {
      continue;
    }
    if (!withinRoot(base, absolute)) continue;
    expanded.push(rel);
    add(absolute, rel);
  }
  return {
    paths,
    unloaded: [...unloaded].filter((path) => !loaded.has(path)),
    expanded,
    hiddenByDirectory,
    ignored: [...ignored],
  };
}

/** How far and how much a filter sweep may look. */
const FIND_LIMIT = 100;
const FIND_DEPTH = 8;
const FIND_VISIT = 4000;

/**
 * Every path under `dir` whose name contains `query`, with the folders leading
 * to it. The tree only knows what it has loaded, so a name three levels down is
 * invisible to its own filter; this is the answer it needs. The walk skips
 * `.git`, stops at a depth and a visit budget, and never leaves `dir`.
 */
export function findListing(
  dir: string,
  query: string,
  options: TreeListOptions = {},
): { paths: string[]; ignored: string[] } {
  const needle = query.trim().toLowerCase();
  if (needle === "") return { paths: [], ignored: [] };
  let base = dir;
  try {
    base = realpathSync(dir);
  } catch {
    return { paths: [], ignored: [] };
  }
  const root = options.root ?? dir;
  let rootReal = root;
  try {
    rootReal = realpathSync(root);
  } catch {
    // an unreadable root still lets the walk below judge against the given path
  }
  const rules = new GitIgnore(root);
  const hideHidden = options.hideHidden === true;
  const hideIgnored = options.gitignore === true;
  const ignoredBase = ignoreBase(root, dir);
  // Breadth first, so a match beside the reader outranks one buried in
  // node_modules: the shallowest name is the one they can actually open.
  const hits: string[] = [];
  let visited = 0;
  const queue: { absolute: string; prefix: string; depth: number }[] = [
    { absolute: dir, prefix: "", depth: 0 },
  ];
  for (let index = 0; index < queue.length; index++) {
    if (hits.length >= FIND_LIMIT || visited > FIND_VISIT) break;
    const { absolute, prefix, depth } = queue[index]!;
    if (depth > FIND_DEPTH) continue;
    let real = absolute;
    try {
      real = realpathSync(absolute);
    } catch {
      continue;
    }
    if (!withinRoot(base, real)) continue;
    for (const entry of readLevel(absolute, rootReal)) {
      if (hits.length >= FIND_LIMIT || visited > FIND_VISIT) break;
      visited++;
      if (entryHidden(entry.name, hideHidden)) continue;
      // With filtering on, node_modules is skipped even without a rule because
      // thousands of packages bury the reader's own file.
      if (hideIgnored && entry.dir && entry.name === "node_modules") continue;
      if (hideIgnored && rules.ignores(ignoredBase + prefix + entry.name, entry.dir)) continue;
      const rel = prefix + entry.name + (entry.dir ? "/" : "");
      if (entry.name.toLowerCase().includes(needle)) hits.push(rel);
      else if (entry.dir) queue.push({ absolute: join(absolute, entry.name), prefix: rel, depth: depth + 1 });
    }
  }

  const paths: string[] = [];
  const ignored: string[] = [];
  const seen = new Set<string>();
  const markIgnored = (path: string, isDir: boolean): void => {
    if (rules.ignores(ignoredBase + path.replace(/\/+$/, ""), isDir)) ignored.push(path);
  };
  for (const hit of hits) {
    const parts = hit.split("/").filter(Boolean);
    for (let index = 1; index < parts.length; index++) {
      const parent = parts.slice(0, index).join("/") + "/";
      if (!seen.has(parent)) {
        seen.add(parent);
        paths.push(parent);
        markIgnored(parent, true);
      }
    }
    if (!seen.has(hit)) {
      seen.add(hit);
      paths.push(hit);
      markIgnored(hit, hit.endsWith("/"));
    }
  }
  return { paths, ignored };
}

/**
 * A tree path resolved under `dir`. The value arrives decoded (it came from a
 * query parameter), so it is validated the same way a request path is and never
 * handed to a decoder again.
 */
export function treePath(dir: string, rel: string): string | null {
  const parts: string[] = [];
  for (const part of rel.split("/")) {
    if (part === "") continue;
    if (part === "." || part === ".." || part.includes("\u0000")) return null;
    parts.push(part);
  }
  let real: string;
  try {
    real = realpathSync(join(dir, ...parts));
  } catch {
    return null;
  }
  return withinRoot(dir, real) ? real : null;
}

const README_PLACES = [".github/", "", "docs/"];
const README_EXTENSIONS = [".md", ".markdown"];

/**
 * The README a directory opens with, chosen the way GitHub picks one: the
 * `.github` directory, then the directory itself, then `docs`. Within one place
 * `.md` beats `.markdown`, an exact `README` name beats other casing, and the
 * name itself matches case-insensitively. A candidate that leaves the directory
 * through a symlink or is no longer a regular file is skipped.
 */
export function readmePath(dir: string): string | null {
  let base = dir;
  try {
    base = realpathSync(dir);
  } catch {
    return null;
  }
  for (const place of README_PLACES) {
    const level = join(base, place);
    let names: string[];
    try {
      names = readdirSync(level);
    } catch {
      continue;
    }
    const ranked: { name: string; rank: number; exact: boolean }[] = [];
    for (const name of names) {
      const lower = name.toLowerCase();
      const rank = README_EXTENSIONS.findIndex((extension) => lower === "readme" + extension);
      if (rank === -1) continue;
      ranked.push({ name, rank, exact: name === "README" + README_EXTENSIONS[rank] });
    }
    ranked.sort(
      (a, b) =>
        a.rank - b.rank || Number(b.exact) - Number(a.exact) || byName(a.name, b.name),
    );
    for (const candidate of ranked) {
      const file = treePath(base, place + candidate.name);
      if (file === null) continue;
      try {
        if (statSync(file).isFile()) return file;
      } catch {
        // a dangling link or a vanished entry is not a README
      }
    }
  }
  return null;
}

