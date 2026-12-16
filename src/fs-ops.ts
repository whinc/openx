// Filesystem operations for writable directory entries: pure functions over
// the registered root and client-supplied relative paths. Every component is
// checked without following symlinks and realpath'd back to the root, so no
// write can escape the directory the user registered.

import { chmodSync, closeSync, constants, copyFileSync, lstatSync, mkdirSync, openSync, readdirSync, realpathSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, type Stats } from "node:fs";
import { join, sep } from "node:path";

export type CreateKind = "file" | "dir";

export type FsErrorKind =
  | "invalid-path"
  | "outside-root"
  | "not-found"
  | "conflict"
  | "permission"
  | "io";

/** A failed operation with a stable kind the HTTP layer can map to a status. */
export class FsError extends Error {
  constructor(
    readonly kind: FsErrorKind,
    message: string,
  ) {
    super(message);
    this.name = "FsError";
  }
}

export function fsStatusFor(kind: FsErrorKind): number {
  switch (kind) {
    case "invalid-path":
    case "outside-root":
      return 400;
    case "not-found":
      return 404;
    case "conflict":
      return 409;
    case "permission":
      return 403;
    case "io":
      return 500;
  }
}

export interface CreateOptions {
  parent?: string;
  name?: string;
  kind: CreateKind;
}

export interface CreatedEntry {
  /** Relative to the entry root, slash-separated. */
  path: string;
  kind: CreateKind;
  name: string;
}

export interface RenameOptions {
  /** Existing path relative to the entry root, slash-separated. */
  path: string;
  /** New basename; the parent directory stays the same. */
  name: string;
  /** Replace an existing non-folder destination only after explicit confirmation. */
  replace?: boolean;
}

export interface RenamedEntry {
  /** New path relative to the entry root, slash-separated. */
  path: string;
  name: string;
  kind: CreateKind;
}

export interface MoveOptions {
  /** Existing path relative to the entry root, slash-separated. */
  path: string;
  /** Existing destination folder relative to the entry root; empty means the root. */
  to: string;
  /** Replace an existing non-folder destination only after explicit confirmation. */
  replace?: boolean;
}

export interface MovedEntry {
  /** New path relative to the entry root, slash-separated. */
  path: string;
  /** Basename, unchanged by a move. */
  name: string;
  kind: CreateKind;
}

export interface DuplicateOptions {
  /** Existing path relative to the entry root, slash-separated. */
  path: string;
}

export interface DuplicatedEntry {
  /** Path of the new copy, relative to the entry root, slash-separated. */
  path: string;
  name: string;
  kind: CreateKind;
}

export interface DirectoryCompletion {
  /** Existing real folders under the root matching the query, relative to the root. */
  directories: string[];
  /** Whether the query names an existing real folder, with the empty query naming the root. */
  valid: boolean;
}

const DEFAULT_NAMES: Record<CreateKind, string> = { file: "untitled", dir: "untitled folder" };
const MAX_DEFAULT_ATTEMPTS = 10_000;

function mapSystemError(error: unknown, fallback: string): FsError {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === "EEXIST") return new FsError("conflict", "That name already exists.");
  if (code === "ENOENT") return new FsError("not-found", "The parent folder does not exist.");
  if (code === "EACCES" || code === "EPERM") {
    return new FsError("permission", "Permission denied.");
  }
  if (code === "ENAMETOOLONG" || code === "EINVAL") {
    return new FsError("invalid-path", "The path is not valid.");
  }
  return new FsError("io", fallback);
}

function relativeParts(value: unknown): string[] {
  if (value === undefined || value === "") return [];
  if (typeof value !== "string" || value.includes("\0") || value.includes("\\") || value.startsWith("/")) {
    throw new FsError("invalid-path", "Paths must be relative to the entry root.");
  }
  const parts = value.split("/");
  for (const part of parts) {
    if (part === "" || part === "." || part === "..") {
      throw new FsError("invalid-path", "Paths must not contain empty, dot or parent segments.");
    }
  }
  return parts;
}

/** Like relativeParts, but one trailing slash on a folder path is allowed. */
function relativeDirParts(value: unknown): string[] {
  let candidate = value;
  if (typeof candidate === "string" && candidate.endsWith("/") && candidate.length > 1) {
    candidate = candidate.slice(0, -1);
  }
  return relativeParts(candidate);
}

function validName(value: unknown): string {
  if (typeof value !== "string" || value === "" || value === "." || value === "..") {
    throw new FsError("invalid-path", "The name is not valid.");
  }
  if (/[\u0000-\u001f\u007f/\\]/.test(value)) {
    throw new FsError("invalid-path", "The name contains characters that are not allowed.");
  }
  return value;
}

function realRootOf(root: string): string {
  let real: string;
  try {
    real = realpathSync(root);
  } catch (error) {
    throw mapSystemError(error, "The entry root is not readable.");
  }
  let stat;
  try {
    stat = statSync(real);
  } catch (error) {
    throw mapSystemError(error, "The entry root is not readable.");
  }
  if (!stat.isDirectory()) throw new FsError("invalid-path", "The entry root is not a directory.");
  return real;
}

function withinRoot(realRoot: string, path: string): boolean {
  return path === realRoot || path.startsWith(realRoot + sep);
}

/**
 * The existing parent directory for a create, with every component checked as
 * a real directory and not a symlink. A symlink anywhere on the way is refused
 * outright, whether it points out of the root or not.
 */
function resolveParent(realRoot: string, parent: unknown): { dir: string; parts: string[] } {
  const parts = relativeParts(parent);
  let current = realRoot;
  for (const part of parts) {
    const next = join(current, part);
    let stat;
    try {
      stat = lstatSync(next);
    } catch (error) {
      throw mapSystemError(error, "The parent folder does not exist.");
    }
    if (stat.isSymbolicLink()) {
      throw new FsError("outside-root", "Symlinked paths are not followed for writes.");
    }
    if (!stat.isDirectory()) {
      throw new FsError("invalid-path", "The parent path is not a directory.");
    }
    current = next;
  }
  let real: string;
  try {
    real = realpathSync(current);
  } catch (error) {
    throw mapSystemError(error, "The parent folder does not exist.");
  }
  if (real !== current || !withinRoot(realRoot, real)) {
    throw new FsError("outside-root", "The path resolves outside the entry root.");
  }
  return { dir: current, parts };
}

function makeEntry(parentDir: string, name: string, kind: CreateKind, rel: string): CreatedEntry {
  const target = join(parentDir, name);
  try {
    if (kind === "file") {
      const fd = openSync(target, "wx", 0o666);
      closeSync(fd);
      try {
        chmodSync(target, 0o644);
      } catch {
        // best effort: a filesystem without chmod still has the file
      }
    } else {
      mkdirSync(target, { mode: 0o777 });
      try {
        chmodSync(target, 0o755);
      } catch {
        // best effort
      }
    }
  } catch (error) {
    throw mapSystemError(error, "Could not create the entry.");
  }
  return { path: rel, kind, name };
}

/**
 * Creates an empty file or folder under `parent` (relative to the entry root).
 * Without a name the default `untitled` / `untitled folder` is used and
 * incremented with `-1`, `-2`… until a free name is found; an explicit name
 * is created exclusively and reports a conflict when anything already uses it.
 */
export function createEntry(root: string, options: CreateOptions): CreatedEntry {
  if (options === null || typeof options !== "object") {
    throw new FsError("invalid-path", "A create request needs a kind.");
  }
  if (options.kind !== "file" && options.kind !== "dir") {
    throw new FsError("invalid-path", "The kind must be file or dir.");
  }
  const realRoot = realRootOf(root);
  const parent = resolveParent(realRoot, options.parent);
  const joined = (name: string): string => [...parent.parts, name].join("/");

  if (options.name !== undefined) {
    const name = validName(options.name);
    return makeEntry(parent.dir, name, options.kind, joined(name));
  }

  const base = DEFAULT_NAMES[options.kind];
  for (let index = 0; index < MAX_DEFAULT_ATTEMPTS; index++) {
    const name = index === 0 ? base : `${base}-${index}`;
    try {
      return makeEntry(parent.dir, name, options.kind, joined(name));
    } catch (error) {
      if (error instanceof FsError && error.kind === "conflict") continue;
      throw error;
    }
  }
  throw new FsError("conflict", "Could not find a free default name.");
}

/**
 * Renames a file or folder in place. The source's parent is walked without
 * following symlinks so only an entry inside the root can move; the source
 * entry itself may be a symlink (only the link is renamed, never its target).
 * An existing destination is refused unless it is the same entry (a case-only
 * rename) or the caller explicitly replaces a single non-folder destination.
 */
export function renameEntry(root: string, options: RenameOptions): RenamedEntry {
  if (options === null || typeof options !== "object") {
    throw new FsError("invalid-path", "A rename request needs a path and a name.");
  }
  const parts = relativeParts(options.path);
  if (parts.length === 0) {
    throw new FsError("invalid-path", "Choose a file or folder to rename.");
  }
  if (options.replace !== undefined && typeof options.replace !== "boolean") {
    throw new FsError("invalid-path", "The replace flag must be a boolean.");
  }
  const name = validName(options.name);
  const realRoot = realRootOf(root);
  const parent = resolveParent(realRoot, parts.slice(0, -1).join("/"));
  const sourceName = parts[parts.length - 1]!;
  const source = join(parent.dir, sourceName);
  let sourceStat;
  try {
    sourceStat = lstatSync(source);
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
      throw new FsError("not-found", "The file or folder no longer exists.");
    }
    throw mapSystemError(error, "Could not rename the entry.");
  }
  const isDir = sourceStat.isDirectory();
  const destinationRel = [...parent.parts, name].join("/");
  const result: RenamedEntry = { path: destinationRel, name, kind: isDir ? "dir" : "file" };
  if (name === sourceName) return result;

  const destination = join(parent.dir, name);
  let destinationStat;
  try {
    destinationStat = lstatSync(destination);
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code !== "ENOENT") {
      throw mapSystemError(error, "Could not rename the entry.");
    }
  }
  if (destinationStat !== undefined) {
    const sameEntry = destinationStat.dev === sourceStat.dev && destinationStat.ino === sourceStat.ino;
    if (!sameEntry) {
      if (options.replace !== true) {
        throw new FsError("conflict", `“${destinationRel}” already exists.`);
      }
      if (isDir) {
        throw new FsError("conflict", `“${destinationRel}” already exists. Folders cannot be replaced.`);
      }
      if (destinationStat.isDirectory()) {
        throw new FsError("conflict", `“${destinationRel}” already exists. A file cannot replace a folder.`);
      }
    }
  }

  try {
    renameSync(source, destination);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT") throw new FsError("not-found", "The file or folder no longer exists.");
    if (code === "EACCES" || code === "EPERM") throw new FsError("permission", "Permission denied.");
    if (code === "EEXIST" || code === "ENOTEMPTY" || code === "EISDIR" || code === "ENOTDIR") {
      throw new FsError("conflict", `“${destinationRel}” already exists.`);
    }
    if (code === "ENAMETOOLONG" || code === "EINVAL") {
      throw new FsError("invalid-path", "The name is not valid.");
    }
    throw new FsError("io", "Could not rename the entry.");
  }
  return result;
}

/**
 * Moves a file or folder to another existing folder under the same entry root.
 * Source and destination parents are walked without following symlinks; the
 * moved entry itself may be a symlink (only the link moves, never its target).
 * The destination folder must be a real folder, not a symlink, and a folder
 * cannot move into itself or its own subtree. Conflicts follow rename: refused
 * by default, and replace covers only a single non-folder over a non-folder.
 */
export function moveEntry(root: string, options: MoveOptions): MovedEntry {
  if (options === null || typeof options !== "object") {
    throw new FsError("invalid-path", "A move request needs a path and a target folder.");
  }
  const sourceParts = relativeParts(options.path);
  if (sourceParts.length === 0) {
    throw new FsError("invalid-path", "Choose a file or folder to move.");
  }
  const targetParts = relativeDirParts(options.to);
  if (options.replace !== undefined && typeof options.replace !== "boolean") {
    throw new FsError("invalid-path", "The replace flag must be a boolean.");
  }
  const realRoot = realRootOf(root);
  const parent = resolveParent(realRoot, sourceParts.slice(0, -1).join("/"));
  const sourceName = sourceParts[sourceParts.length - 1]!;
  const source = join(parent.dir, sourceName);
  let sourceStat;
  try {
    sourceStat = lstatSync(source);
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
      throw new FsError("not-found", "The file or folder no longer exists.");
    }
    throw mapSystemError(error, "Could not move the entry.");
  }
  const isDir = sourceStat.isDirectory();
  if (
    isDir &&
    targetParts.length >= sourceParts.length &&
    sourceParts.every((part, index) => targetParts[index] === part)
  ) {
    throw new FsError("invalid-path", "A folder cannot be moved into itself.");
  }
  const target = resolveParent(realRoot, targetParts.join("/"));
  const sourceRel = sourceParts.join("/");
  const destinationRel = [...target.parts, sourceName].join("/");
  const result: MovedEntry = { path: destinationRel, name: sourceName, kind: isDir ? "dir" : "file" };
  if (destinationRel === sourceRel) return result;

  const destination = join(target.dir, sourceName);
  let destinationStat;
  try {
    destinationStat = lstatSync(destination);
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code !== "ENOENT") {
      throw mapSystemError(error, "Could not move the entry.");
    }
  }
  if (destinationStat !== undefined) {
    const sameEntry = destinationStat.dev === sourceStat.dev && destinationStat.ino === sourceStat.ino;
    if (!sameEntry) {
      if (options.replace !== true) {
        throw new FsError("conflict", `“${destinationRel}” already exists.`);
      }
      if (isDir) {
        throw new FsError("conflict", `“${destinationRel}” already exists. Folders cannot be replaced.`);
      }
      if (destinationStat.isDirectory()) {
        throw new FsError("conflict", `“${destinationRel}” already exists. A file cannot replace a folder.`);
      }
    }
  }

  try {
    renameSync(source, destination);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT") throw new FsError("not-found", "The file or folder no longer exists.");
    if (code === "EACCES" || code === "EPERM") throw new FsError("permission", "Permission denied.");
    if (code === "EEXIST" || code === "ENOTEMPTY" || code === "EISDIR" || code === "ENOTDIR") {
      throw new FsError("conflict", `“${destinationRel}” already exists.`);
    }
    if (code === "ENAMETOOLONG" || code === "EINVAL") {
      throw new FsError("invalid-path", "The name is not valid.");
    }
    throw new FsError("io", "Could not move the entry.");
  }
  return result;
}

function directoryQueryParts(value: string): string[] {
  if (value === "") return [];
  return relativeDirParts(value);
}

/** True when every segment is a real directory (never a symlink) under the real root. */
function isRealDirectoryPath(realRoot: string, parts: string[]): boolean {
  let current = realRoot;
  for (const part of parts) {
    const next = join(current, part);
    let stat;
    try {
      stat = lstatSync(next);
    } catch {
      return false;
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) return false;
    current = next;
  }
  return true;
}

/**
 * Suggests existing real folders for the Move to dialog. Symlinks are never
 * listed or followed, so every suggestion is a target moveEntry can accept.
 */
export function completeDirectories(root: string, query: string): DirectoryCompletion {
  if (typeof query !== "string") {
    throw new FsError("invalid-path", "The query must be a string.");
  }
  const realRoot = realRootOf(root);
  let parts: string[];
  try {
    parts = directoryQueryParts(query);
  } catch {
    return { directories: [], valid: false };
  }
  const normalized = parts.join("/");
  const valid = isRealDirectoryPath(realRoot, parts);
  const limit = 50;
  const scanLimit = 10_000;
  if (normalized === "") {
    const directories: string[] = [];
    let entries;
    try {
      entries = readdirSync(realRoot, { withFileTypes: true });
    } catch (error) {
      throw mapSystemError(error, "The entry root is not readable.");
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      directories.push(entry.name);
      if (directories.length >= limit) break;
    }
    directories.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
    return { directories, valid };
  }

  const matched: string[] = [];
  let scanned = 0;
  const stack: { dir: string; rel: string[] }[] = [{ dir: realRoot, rel: [] }];
  while (stack.length > 0 && scanned < scanLimit) {
    const current = stack.pop()!;
    let entries;
    try {
      entries = readdirSync(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const rel = [...current.rel, entry.name];
      const relPath = rel.join("/");
      const matches = relPath.startsWith(normalized);
      const ancestor = normalized.startsWith(relPath + "/");
      if (matches) {
        matched.push(relPath);
        if (matched.length >= limit * 4) break;
      }
      if ((matches || ancestor) && scanned < scanLimit) {
        scanned += 1;
        stack.push({ dir: join(current.dir, entry.name), rel });
      }
    }
    if (matched.length >= limit * 4) break;
  }
  matched.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  return { directories: matched.slice(0, limit), valid };
}

/** The nth candidate name for a copy: `name copy.ext`, then `name copy 2.ext`… */
function duplicateCandidate(name: string, isDir: boolean, attempt: number): string {
  let base = name;
  let extension = "";
  if (!isDir) {
    const dot = name.lastIndexOf(".");
    if (dot > 0 && dot < name.length - 1) {
      base = name.slice(0, dot);
      extension = name.slice(dot);
    }
  }
  const suffix = attempt === 0 ? " copy" : ` copy ${attempt + 1}`;
  return base + suffix + extension;
}

function copyFileExclusive(source: string, destination: string, sourceStat: Stats): void {
  if (sourceStat.isSymbolicLink()) {
    symlinkSync(readlinkSync(source), destination);
    return;
  }
  copyFileSync(source, destination, constants.COPYFILE_EXCL);
  try {
    chmodSync(destination, sourceStat.mode & 0o777);
  } catch {
    // best effort: a filesystem without chmod still has the copy
  }
}

function copyEntryExclusive(source: string, destination: string, sourceStat: Stats): void {
  if (sourceStat.isDirectory()) {
    // Create writable first so a read-only source folder can still receive
    // its children; the source mode is applied once the subtree is complete.
    mkdirSync(destination, { mode: 0o700 });
    try {
      for (const name of readdirSync(source)) {
        const childSource = join(source, name);
        copyEntryExclusive(childSource, join(destination, name), lstatSync(childSource));
      }
      chmodSync(destination, sourceStat.mode & 0o777);
    } catch (error) {
      rmSync(destination, { recursive: true, force: true });
      throw error;
    }
    return;
  }
  if (sourceStat.isFile() || sourceStat.isSymbolicLink()) {
    copyFileExclusive(source, destination, sourceStat);
    return;
  }
  throw new FsError("invalid-path", "Only regular files and folders can be copied.");
}

/**
 * Copies a file or folder beside itself under a `copy` name, incrementing the
 * name until it is free so no existing entry is overwritten. The source parent
 * is walked without following symlinks, and symlinks inside the copied subtree
 * are recreated as links rather than followed.
 */
export function duplicateEntry(root: string, options: DuplicateOptions): DuplicatedEntry {
  if (options === null || typeof options !== "object") {
    throw new FsError("invalid-path", "A duplicate request needs a path.");
  }
  const parts = relativeParts(options.path);
  if (parts.length === 0) {
    throw new FsError("invalid-path", "Choose a file or folder to duplicate.");
  }
  const realRoot = realRootOf(root);
  const parent = resolveParent(realRoot, parts.slice(0, -1).join("/"));
  const sourceName = parts[parts.length - 1]!;
  const source = join(parent.dir, sourceName);
  let sourceStat: Stats;
  try {
    sourceStat = lstatSync(source);
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
      throw new FsError("not-found", "The file or folder no longer exists.");
    }
    throw mapSystemError(error, "Could not duplicate the entry.");
  }
  const isDir = sourceStat.isDirectory();
  const kind: CreateKind = isDir ? "dir" : "file";
  for (let attempt = 0; attempt < MAX_DEFAULT_ATTEMPTS; attempt++) {
    const candidate = duplicateCandidate(sourceName, isDir, attempt);
    const destination = join(parent.dir, candidate);
    try {
      copyEntryExclusive(source, destination, sourceStat);
    } catch (error) {
      if ((error as NodeJS.ErrnoException | undefined)?.code === "EEXIST") continue;
      if (error instanceof FsError) throw error;
      throw mapSystemError(error, "Could not duplicate the entry.");
    }
    return { path: [...parent.parts, candidate].join("/"), name: candidate, kind };
  }
  throw new FsError("conflict", "Could not find a free copy name.");
}
