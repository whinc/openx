// Filesystem operations for writable directory entries: pure functions over
// the registered root and client-supplied relative paths. Every component is
// checked without following symlinks and realpath'd back to the root, so no
// write can escape the directory the user registered.

import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  fchmodSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
  type Stats,
} from "node:fs";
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
