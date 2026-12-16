// Filesystem operations for writable directory entries: pure functions over
// the registered root and client-supplied relative paths. Every component is
// checked without following symlinks and realpath'd back to the root, so no
// write can escape the directory the user registered.

import { randomBytes } from "node:crypto";
import { chmodSync, closeSync, constants, copyFileSync, fchmodSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync, writeSync, type Stats } from "node:fs";
import { homedir } from "node:os";
import { join, sep } from "node:path";

export type CreateKind = "file" | "dir";

export type FsErrorKind =
  | "invalid-path"
  | "outside-root"
  | "not-found"
  | "conflict"
  | "not-editable"
  | "permission"
  | "io";

/** A failed operation with a stable kind the HTTP layer can map to a status. */
export class FsError extends Error {
  constructor(
    readonly kind: FsErrorKind,
    message: string,
    /** Structured details the HTTP layer can pass through to the client. */
    readonly details?: Record<string, unknown>,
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
    case "not-editable":
      return 415;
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

export interface TrashOptions {
  /** Defaults to the running platform; injectable so both layouts are testable. */
  platform?: NodeJS.Platform;
  /** Defaults to the user's home directory. */
  home?: string;
  /** XDG_DATA_HOME on Linux; defaults to the environment or ~/.local/share. */
  xdgDataHome?: string;
  /** Overrides the whole trash root (OPENX_TRASH_DIR or a test fixture). */
  trashDir?: string;
  /** Clock for DeletionDate, injectable for deterministic tests. */
  now?: Date;
}

export interface DeleteHooks {
  /** Seam for simulating a cross-device rename or an I/O failure. */
  rename?: (source: string, destination: string) => void;
  copy?: (source: string, destination: string, stat: Stats) => void;
  remove?: (source: string) => void;
}

export interface DeleteOptions {
  /** Existing path relative to the entry root, slash-separated. */
  path: string;
  /** Required to move a non-empty folder into the trash. */
  recursive?: boolean;
  trash?: TrashOptions;
  hooks?: DeleteHooks;
}

export interface EntrySummary {
  path: string;
  kind: CreateKind;
  name: string;
  /** A file counts as one file; a folder counts its descendants, not itself. */
  files: number;
  folders: number;
}

export interface DeletedEntry {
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

/** Text editing is limited to UTF-8, non-binary files up to this size. */
export const MAX_EDIT_BYTES = 2 * 1024 * 1024;

export interface EditBaseline {
  mtimeMs: number;
  size: number;
}

export interface EditedContent {
  /** Relative to the entry root, slash-separated. */
  path: string;
  content: string;
  baseline: EditBaseline;
}

export interface Editability {
  editable: boolean;
  message?: string;
}

export interface SaveEditOptions {
  /** Existing path relative to the entry root, slash-separated. */
  path: string;
  content: string;
  /** The mtime and size returned when the file was loaded. */
  baseline: EditBaseline;
  /** Replace a file that changed since it was loaded, after explicit user confirmation. */
  overwrite?: boolean;
}

export interface SavedEdit {
  path: string;
  baseline: EditBaseline;
}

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
 * Validates a file target relative to the root. Every parent component is
 * walked without following symlinks, and a symlink at the target itself is
 * refused too: editing never reads or replaces a link's destination.
 */
function resolveEditableTarget(realRoot: string, value: unknown): { target: string; dir: string; rel: string; stat: Stats } {
  const parts = relativeParts(value);
  if (parts.length === 0) throw new FsError("invalid-path", "Choose a file to edit.");
  const parent = resolveParent(realRoot, parts.slice(0, -1).join("/"));
  const name = parts[parts.length - 1]!;
  const target = join(parent.dir, name);
  let stat;
  try {
    stat = lstatSync(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
      throw new FsError("not-found", "The file no longer exists.");
    }
    throw mapSystemError(error, "Could not read the file.");
  }
  if (stat.isSymbolicLink()) {
    throw new FsError("outside-root", "Symlinks cannot be edited.");
  }
  if (!stat.isFile()) {
    throw new FsError("not-editable", "Only files can be edited.");
  }
  return { target, dir: parent.dir, rel: [...parent.parts, name].join("/"), stat };
}

function binaryContent(bytes: Uint8Array): boolean {
  let control = 0;
  for (const byte of bytes) {
    if (byte === 0) return true;
    if ((byte < 0x09 || (byte > 0x0d && byte < 0x20) || byte === 0x7f) && ++control > bytes.length / 10) {
      return true;
    }
  }
  return false;
}

const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function decodeEditableText(bytes: Uint8Array): string {
  if (bytes.byteLength > MAX_EDIT_BYTES) {
    throw new FsError("not-editable", "Files larger than 2 MiB cannot be edited.");
  }
  if (binaryContent(bytes)) {
    throw new FsError("not-editable", "Binary files cannot be edited.");
  }
  try {
    return UTF8_DECODER.decode(bytes);
  } catch {
    throw new FsError("not-editable", "Only UTF-8 text files can be edited.");
  }
}

function baselineOf(stat: { mtimeMs: number; size: number }): EditBaseline {
  return { mtimeMs: stat.mtimeMs, size: stat.size };
}

/**
 * Loads a file for in-place editing and reports the mtime and size baseline
 * a later save has to carry. Only regular UTF-8, non-binary files up to 2 MiB
 * qualify; symlinked targets and parents are refused.
 */
export function readForEdit(root: string, value: unknown): EditedContent {
  const realRoot = realRootOf(root);
  const resolved = resolveEditableTarget(realRoot, value);
  if (resolved.stat.size > MAX_EDIT_BYTES) {
    throw new FsError("not-editable", "Files larger than 2 MiB cannot be edited.");
  }
  let bytes: Buffer;
  try {
    bytes = readFileSync(resolved.target);
  } catch (error) {
    throw mapSystemError(error, "Could not read the file.");
  }
  const content = decodeEditableText(bytes);
  let stat;
  try {
    stat = lstatSync(resolved.target);
  } catch (error) {
    throw mapSystemError(error, "Could not read the file.");
  }
  if (stat.isSymbolicLink()) throw new FsError("outside-root", "Symlinks cannot be edited.");
  if (!stat.isFile()) throw new FsError("not-editable", "Only files can be edited.");
  return { path: resolved.rel, content, baseline: baselineOf(stat) };
}

/** Whether a file can be edited, with the sentence the page shows when it cannot. */
export function editabilityOf(root: string, path: unknown): Editability {
  try {
    readForEdit(root, path);
    return { editable: true };
  } catch (error) {
    if (error instanceof FsError) {
      if (error.kind === "outside-root" || error.kind === "not-editable" || error.kind === "not-found") {
        return { editable: false, message: error.message };
      }
      return { editable: false, message: error.kind === "permission" ? "Permission denied." : "This file cannot be edited." };
    }
    return { editable: false, message: "This file cannot be edited." };
  }
}

function writeTemporaryFile(dir: string, bytes: Uint8Array, mode: number): string {
  for (let attempt = 0; attempt < 10; attempt++) {
    const temp = join(dir, `.openx-tmp-${randomBytes(6).toString("hex")}`);
    let fd: number;
    try {
      fd = openSync(temp, "wx", mode);
    } catch (error) {
      if ((error as NodeJS.ErrnoException | undefined)?.code === "EEXIST") continue;
      throw mapSystemError(error, "Could not save the file.");
    }
    try {
      let offset = 0;
      while (offset < bytes.byteLength) {
        offset += writeSync(fd, bytes, offset, bytes.byteLength - offset);
      }
      fchmodSync(fd, mode);
      fsyncSync(fd);
      closeSync(fd);
      return temp;
    } catch (error) {
      try {
        closeSync(fd);
      } catch {
        // already closed
      }
      try {
        unlinkSync(temp);
      } catch {
        // nothing to clean up
      }
      throw mapSystemError(error, "Could not save the file.");
    }
  }
  throw new FsError("io", "Could not create a temporary file.");
}

/**
 * Saves edited text through a same-directory temporary file and rename, so an
 * interrupted save never truncates the original and hard links outside the
 * root keep their old inode. The original permissions are copied to the temp
 * file before it replaces the target. A stale baseline is a conflict unless
 * overwrite is explicitly true.
 */
export function saveForEdit(root: string, options: SaveEditOptions): SavedEdit {
  if (options === null || typeof options !== "object") {
    throw new FsError("invalid-path", "A save request needs a path, content and baseline.");
  }
  if (typeof options.content !== "string") {
    throw new FsError("invalid-path", "The content must be text.");
  }
  if (options.overwrite !== undefined && typeof options.overwrite !== "boolean") {
    throw new FsError("invalid-path", "The overwrite flag must be a boolean.");
  }
  const baseline = options.baseline;
  if (
    baseline === null ||
    typeof baseline !== "object" ||
    typeof baseline.mtimeMs !== "number" ||
    !Number.isFinite(baseline.mtimeMs) ||
    typeof baseline.size !== "number" ||
    !Number.isInteger(baseline.size) ||
    baseline.size < 0
  ) {
    throw new FsError("invalid-path", "The baseline is not valid.");
  }
  const bytes = Buffer.from(options.content, "utf8");
  if (bytes.byteLength > MAX_EDIT_BYTES) {
    throw new FsError("not-editable", "Files larger than 2 MiB cannot be edited.");
  }
  const realRoot = realRootOf(root);
  const resolved = resolveEditableTarget(realRoot, options.path);
  const changed = (stat: { mtimeMs: number; size: number }): boolean =>
    stat.size !== baseline.size || stat.mtimeMs !== baseline.mtimeMs;
  if (options.overwrite !== true && changed(resolved.stat)) {
    throw new FsError("conflict", "The file changed on disk since it was opened.");
  }
  const mode = resolved.stat.mode & 0o7777;
  const temp = writeTemporaryFile(resolved.dir, bytes, mode);
  try {
    if (options.overwrite !== true) {
      const now = lstatSync(resolved.target);
      if (now.isSymbolicLink()) throw new FsError("outside-root", "Symlinks cannot be edited.");
      if (!now.isFile()) throw new FsError("not-editable", "Only files can be edited.");
      if (changed(now)) throw new FsError("conflict", "The file changed on disk since it was opened.");
    }
    renameSync(temp, resolved.target);
  } catch (error) {
    try {
      unlinkSync(temp);
    } catch {
      // the temp file is already gone
    }
    if (error instanceof FsError) throw error;
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT") throw new FsError("not-found", "The file no longer exists.");
    if (code === "EACCES" || code === "EPERM") throw new FsError("permission", "Permission denied.");
    throw new FsError("io", "Could not save the file.");
  }
  let stat;
  try {
    stat = lstatSync(resolved.target);
  } catch (error) {
    throw mapSystemError(error, "Could not read the saved file.");
  }
  return { path: resolved.rel, baseline: baselineOf(stat) };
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

interface ResolvedSource {
  name: string;
  source: string;
  stat: Stats;
  parts: string[];
}

function resolveSource(realRoot: string, rawPath: unknown): ResolvedSource {
  const parts = relativeParts(rawPath);
  if (parts.length === 0) {
    throw new FsError("invalid-path", "Choose a file or folder.");
  }
  const parent = resolveParent(realRoot, parts.slice(0, -1).join("/"));
  const name = parts[parts.length - 1]!;
  const source = join(parent.dir, name);
  let stat: Stats;
  try {
    stat = lstatSync(source);
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
      throw new FsError("not-found", "The file or folder no longer exists.");
    }
    throw mapSystemError(error, "Could not read the entry.");
  }
  return { name, source, stat, parts };
}

function countContents(dir: string): { files: number; folders: number } {
  let files = 0;
  let folders = 0;
  const walk = (current: string): void => {
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch (error) {
      throw mapSystemError(error, "Could not read the folder.");
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        folders += 1;
        walk(join(current, entry.name));
      } else {
        files += 1;
      }
    }
  };
  walk(dir);
  return { files, folders };
}

/**
 * Summarises the entry a delete or a confirmation dialog is about. For a
 * folder the counts are its descendants without following symlinks.
 */
export function describeEntry(root: string, path: unknown): EntrySummary {
  const realRoot = realRootOf(root);
  const resolved = resolveSource(realRoot, path);
  const isDir = resolved.stat.isDirectory();
  const counts = isDir ? countContents(resolved.source) : { files: 1, folders: 0 };
  return {
    path: resolved.parts.join("/"),
    kind: isDir ? "dir" : "file",
    name: resolved.name,
    ...counts,
  };
}

interface TrashLocation {
  filesDir: string;
  /** Linux writes a .trashinfo beside each trashed file; macOS does not. */
  infoDir: string | null;
}

function nonEmpty(value: string | undefined): string | null {
  return value === undefined || value === "" ? null : value;
}

function resolveTrashLocation(options: TrashOptions = {}): TrashLocation {
  const platform = options.platform ?? process.platform;
  const home = options.home ?? homedir();
  const injected = nonEmpty(options.trashDir) ?? nonEmpty(process.env.OPENX_TRASH_DIR);
  if (platform === "darwin") {
    return { filesDir: injected ?? join(home, ".Trash"), infoDir: null };
  }
  const xdg =
    nonEmpty(options.xdgDataHome) ?? nonEmpty(process.env.XDG_DATA_HOME) ?? join(home, ".local", "share");
  return {
    filesDir: join(injected ?? join(xdg, "Trash"), "files"),
    infoDir: join(injected ?? join(xdg, "Trash"), "info"),
  };
}

function pathExists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") return false;
    throw mapSystemError(error, "Could not inspect the Trash.");
  }
}

/** name.ext becomes "name 2.ext"; folders get the suffix after the name. */
function trashedCandidate(name: string, isDir: boolean, attempt: number): string {
  if (attempt === 1) return name;
  if (isDir) return name + " " + attempt;
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return name + " " + attempt;
  return name.slice(0, dot) + " " + attempt + name.slice(dot);
}

function encodeTrashPath(path: string): string {
  return path.split("/").map((part) => encodeURIComponent(part)).join("/");
}

function trashInfoText(source: string, now: Date): string {
  const pad = (value: number): string => String(value).padStart(2, "0");
  const date =
    now.getFullYear() + "-" + pad(now.getMonth() + 1) + "-" + pad(now.getDate()) +
    "T" + pad(now.getHours()) + ":" + pad(now.getMinutes()) + ":" + pad(now.getSeconds());
  return "[Trash Info]\nPath=" + encodeTrashPath(source) + "\nDeletionDate=" + date + "\n";
}

function mapDeleteError(error: unknown, fallback: string): FsError {
  const mapped = mapSystemError(error, fallback);
  if (mapped.kind === "not-found") {
    return new FsError("not-found", "The file or folder no longer exists.");
  }
  return mapped;
}

function copyEntry(source: string, destination: string, stat: Stats): void {
  if (stat.isSymbolicLink()) {
    symlinkSync(readlinkSync(source), destination);
    return;
  }
  if (stat.isDirectory()) {
    mkdirSync(destination, { mode: 0o700 });
    for (const entry of readdirSync(source, { withFileTypes: true })) {
      const child = join(source, entry.name);
      copyEntry(child, join(destination, entry.name), lstatSync(child));
    }
    try {
      chmodSync(destination, stat.mode & 0o7777);
    } catch {
      // best effort: a filesystem without chmod still has the copy
    }
    return;
  }
  if (stat.isFile()) {
    copyFileSync(source, destination, constants.COPYFILE_EXCL);
    try {
      chmodSync(destination, stat.mode & 0o7777);
    } catch {
      // best effort
    }
    return;
  }
  throw new FsError("io", "This kind of entry cannot be moved to the Trash.");
}

/**
 * Moves an entry into the system trash. A direct rename is tried first; when
 * the trash lives on another device (EXDEV) the entry is copied, then the
 * source removed. A failure anywhere returns an error and never falls back to
 * a permanent delete; a source that cannot be removed after its copy stays
 * alongside the trash copy instead of being silently reported as gone.
 */
function moveIntoTrash(source: string, destination: string, stat: Stats, hooks: DeleteHooks | undefined): void {
  const rename =
    hooks?.rename ??
    ((from: string, to: string): void => {
      renameSync(from, to);
    });
  try {
    rename(source, destination);
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code !== "EXDEV") {
      throw mapDeleteError(error, "Could not move the entry to the Trash.");
    }
  }
  const copy = hooks?.copy ?? copyEntry;
  try {
    copy(source, destination, stat);
  } catch (error) {
    try {
      rmSync(destination, { recursive: true, force: true });
    } catch {
      // the partial copy stays harmless beside the intact source
    }
    throw mapDeleteError(error, "Could not copy the entry to the Trash.");
  }
  const remove =
    hooks?.remove ??
    ((target: string): void => {
      rmSync(target, { recursive: true, force: false });
    });
  try {
    remove(source);
  } catch (error) {
    // Keep the trash copy: the source may already be partially removed, and
    // deleting the copy as well would be the one unrecoverable loss.
    throw mapDeleteError(error, "Could not remove the entry after copying it to the Trash.");
  }
}

/**
 * Deletes an entry by moving it into the system trash (macOS ~/.Trash, Linux
 * freedesktop $XDG_DATA_HOME/Trash). The parent is walked without following
 * symlinks; a symlink entry itself is moved as a link and its target is never
 * touched. A non-empty folder requires recursive:true, so an accidental or
 * bare API call cannot swallow its contents.
 */
export function deleteEntry(root: string, options: DeleteOptions): DeletedEntry {
  if (options === null || typeof options !== "object") {
    throw new FsError("invalid-path", "A delete request needs a path.");
  }
  if (options.recursive !== undefined && typeof options.recursive !== "boolean") {
    throw new FsError("invalid-path", "The recursive flag must be a boolean.");
  }
  const realRoot = realRootOf(root);
  const resolved = resolveSource(realRoot, options.path);
  const isDir = resolved.stat.isDirectory();
  if (isDir && options.recursive !== true) {
    const counts = countContents(resolved.source);
    if (counts.files + counts.folders > 0) {
      throw new FsError(
        "conflict",
        "“" + resolved.name + "” is not empty (" + counts.files + " files, " + counts.folders + " folders).",
        { reason: "not-empty", ...counts },
      );
    }
  }
  const location = resolveTrashLocation(options.trash);
  try {
    mkdirSync(location.filesDir, { recursive: true, mode: 0o700 });
    if (location.infoDir !== null) mkdirSync(location.infoDir, { recursive: true, mode: 0o700 });
  } catch (error) {
    throw mapSystemError(error, "Could not prepare the Trash.");
  }

  const infoText = location.infoDir === null ? null : trashInfoText(resolved.source, options.trash?.now ?? new Date());
  let destination: string | null = null;
  let infoPath: string | null = null;
  for (let attempt = 1; attempt <= MAX_DEFAULT_ATTEMPTS; attempt++) {
    const name = trashedCandidate(resolved.name, isDir, attempt);
    const candidate = join(location.filesDir, name);
    if (pathExists(candidate)) continue;
    let candidateInfo: string | null = null;
    if (location.infoDir !== null) {
      candidateInfo = join(location.infoDir, name + ".trashinfo");
      if (pathExists(candidateInfo)) continue;
      try {
        writeFileSync(candidateInfo, infoText!, { flag: "wx" });
      } catch (error) {
        if ((error as NodeJS.ErrnoException | undefined)?.code === "EEXIST") continue;
        throw mapSystemError(error, "Could not write the Trash information file.");
      }
    }
    destination = candidate;
    infoPath = candidateInfo;
    break;
  }
  if (destination === null) {
    throw new FsError("conflict", "Could not find a free name in the Trash.");
  }
  try {
    moveIntoTrash(resolved.source, destination, resolved.stat, options.hooks);
  } catch (error) {
    if (infoPath !== null) {
      try {
        unlinkSync(infoPath);
      } catch {
        // best effort: the entry never moved, so a leftover info file is stale
      }
    }
    throw error;
  }
  return {
    path: resolved.parts.join("/"),
    name: resolved.name,
    kind: isDir ? "dir" : "file",
  };
}
