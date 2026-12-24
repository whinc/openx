// Filesystem operations for writable directory entries: pure functions over
// the served root and client-supplied paths relative to it. Every component is
// checked without following symlinks and realpath'd back to the root, so no
// write can escape the directory the user registered.
// node:fs sync primitives stay because the atomic primitives (open/fsync/rename/lstat)
// and the byte-level editability check must run synchronously over the same fd.

import { randomBytes } from "node:crypto";
import { chmodSync, closeSync, constants, copyFileSync, fchmodSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync, writeSync, type Stats } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { t, type MessageKey } from "./i18n.ts";
import {
  parseRelativeDirParts,
  parseRelativeParts,
  PathViolation,
  resolveWriteEntry,
  resolveWriteParent,
  validateWriteName,
} from "./path-containment.ts";

export type CreateKind = "file" | "dir";

export type FsErrorKind =
  | "invalid-path"
  | "outside-root"
  | "not-found"
  | "conflict"
  | "save-conflict"
  | "not-editable"
  | "permission"
  | "trash-failure"
  | "io";

export class FsError extends Error {
  constructor(
    readonly kind: FsErrorKind,
    message: string,
    readonly details?: Record<string, unknown>,
    readonly status?: number,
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
    case "save-conflict":
      return 409;
    case "not-editable":
      return 415;
    case "permission":
      return 403;
    case "trash-failure":
    case "io":
      return 500;
  }
}

export function fsStatusForError(error: FsError): number {
  return error.status ?? fsStatusFor(error.kind);
}

export interface CreateOptions {
  parent?: string;
  name?: string;
  kind: CreateKind;
}

export interface CreatedEntry {
  /** Relative to the served root, slash-separated. */
  path: string;
  kind: CreateKind;
  name: string;
}

export interface RelocateHooks {
  /** Test seam for simulating a cross-device rename or an I/O failure. */
  rename?: (source: string, destination: string) => void;
  copy?: (source: string, destination: string, stat: Stats) => void;
  remove?: (source: string) => void;
}

export interface RenameOptions {
  /** Existing path relative to the served root, slash-separated. */
  path: string;
  /** New basename; the parent directory stays the same. */
  name: string;
  /** Replace an existing non-folder destination only after explicit confirmation. */
  replace?: boolean;
  hooks?: RelocateHooks;
}

export interface RenamedEntry {
  /** New path relative to the served root, slash-separated. */
  path: string;
  name: string;
  kind: CreateKind;
}

export interface MoveOptions {
  /** Existing path relative to the served root, slash-separated. */
  path: string;
  /** Existing destination folder relative to the served root; empty means the root. */
  to: string;
  /** Replace an existing non-folder destination only after explicit confirmation. */
  replace?: boolean;
  hooks?: RelocateHooks;
}

export interface MovedEntry {
  /** New path relative to the served root, slash-separated. */
  path: string;
  /** Basename, unchanged by a move. */
  name: string;
  kind: CreateKind;
}

export interface DuplicateOptions {
  /** Existing path relative to the served root, slash-separated. */
  path: string;
}

export interface DuplicatedEntry {
  /** Path of the new copy, relative to the served root, slash-separated. */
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
  /** Existing path relative to the served root, slash-separated. */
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
/** The listing's editability check reads this much; edit-load validates the rest. */
const EDIT_SAMPLE_BYTES = 8192;

export interface EditBaseline {
  mtimeMs: number;
  size: number;
}

export interface EditedContent {
  /** Relative to the served root, slash-separated. */
  path: string;
  content: string;
  baseline: EditBaseline;
}

export interface Editability {
  editable: boolean;
  message?: string;
}

export interface SaveEditOptions {
  /** Existing path relative to the served root, slash-separated. */
  path: string;
  content: string;
  /** The mtime and size returned when the file was loaded. */
  baseline: EditBaseline;
}

export interface SavedEdit {
  path: string;
  baseline: EditBaseline;
}

function mapSystemError(error: unknown, fallback: string): FsError {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === "EEXIST") return new FsError("conflict", t("error.exists"));
  if (code === "ENOENT") return new FsError("not-found", t("error.parentMissing"));
  if (code === "EACCES" || code === "EPERM") {
    return new FsError("permission", t("error.permission"));
  }
  if (code === "ENAMETOOLONG" || code === "EINVAL") {
    return new FsError("invalid-path", t("error.invalidPath"));
  }
  return new FsError("io", fallback);
}

/** How fs-ops words a violation its messages differ by operation. */
interface WritePathMessages {
  emptyPath: MessageKey;
  missing: MessageKey;
  system: MessageKey;
}

const DEFAULT_PATH_MESSAGES: WritePathMessages = {
  emptyPath: "error.chooseFile",
  missing: "error.gone",
  system: "error.invalidPath",
};

function asFsPathError(error: unknown, messages: Partial<WritePathMessages> = {}): FsError {
  if (!(error instanceof PathViolation)) throw error;
  const words = { ...DEFAULT_PATH_MESSAGES, ...messages };
  switch (error.reason) {
    case "relative-root":
      return new FsError("invalid-path", t("error.relativeRoot"));
    case "segments":
      return new FsError("invalid-path", t("error.segments"));
    case "invalid-name":
      return new FsError("invalid-path", t("error.invalidName"));
    case "invalid-chars":
      return new FsError("invalid-path", t("error.invalidChars"));
    case "empty-path":
      return new FsError("invalid-path", t(words.emptyPath));
    case "parent-missing":
      return new FsError("not-found", t("error.parentMissing"));
    case "parent-not-dir":
      return new FsError("invalid-path", t("error.parentNotDir"));
    case "parent-io":
      return mapSystemError(error.cause, t("error.parentMissing"));
    case "symlink-write":
      return new FsError("outside-root", t("error.symlinkWrite"));
    case "outside-root":
      return new FsError("outside-root", t("error.outsideRoot"));
    case "missing":
      return new FsError("not-found", t(words.missing));
    case "io":
      return mapSystemError(error.cause, t(words.system));
    case "symlink-entry":
      return new FsError("outside-root", t("error.symlinkEdit"));
  }
}

function relativeParts(value: unknown): string[] {
  try {
    return parseRelativeParts(value);
  } catch (error) {
    throw asFsPathError(error);
  }
}

/** Like relativeParts, but one trailing slash on a folder path is allowed. */
function relativeDirParts(value: unknown): string[] {
  try {
    return parseRelativeDirParts(value);
  } catch (error) {
    throw asFsPathError(error);
  }
}

function validName(value: unknown): string {
  try {
    return validateWriteName(value);
  } catch (error) {
    throw asFsPathError(error);
  }
}

function realRootOf(root: string): string {
  let real: string;
  try {
    real = realpathSync(root);
  } catch (error) {
    throw mapSystemError(error, t("error.rootUnreadable"));
  }
  let stat;
  try {
    stat = statSync(real);
  } catch (error) {
    throw mapSystemError(error, t("error.rootUnreadable"));
  }
  if (!stat.isDirectory()) throw new FsError("invalid-path", t("error.rootNotDir"));
  return real;
}

/** The existing parent directory for a create, through the write policy. */
function resolveParent(realRoot: string, parent: unknown): { dir: string; parts: string[] } {
  try {
    return resolveWriteParent(realRoot, parent);
  } catch (error) {
    throw asFsPathError(error);
  }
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
    throw mapSystemError(error, t("error.createFailed"));
  }
  return { path: rel, kind, name };
}

/**
 * Creates an empty file or folder under `parent` (relative to the served root).
 * Without a name the default `untitled` / `untitled folder` is used and
 * incremented with `-1`, `-2`… until a free name is found; an explicit name
 * is created exclusively and reports a conflict when anything already uses it.
 */
export function createEntry(root: string, options: CreateOptions): CreatedEntry {
  if (options === null || typeof options !== "object") {
    throw new FsError("invalid-path", t("error.createNeedsKind"));
  }
  if (options.kind !== "file" && options.kind !== "dir") {
    throw new FsError("invalid-path", t("error.createKind"));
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
  throw new FsError("conflict", t("error.freeDefaultName"));
}

/**
 * Validates a file target relative to the root. Every parent component is
 * walked without following symlinks, and a symlink at the target itself is
 * refused too: editing never reads or replaces a link's destination.
 */
function resolveEditableTarget(realRoot: string, value: unknown): { target: string; dir: string; rel: string; stat: Stats } {
  let resolved;
  try {
    resolved = resolveWriteEntry(realRoot, value, { symlinkEntry: "refuse" });
  } catch (error) {
    throw asFsPathError(error, {
      emptyPath: "error.chooseFile",
      missing: "error.fileGone",
      system: "error.readFile",
    });
  }
  if (!resolved.stat.isFile()) {
    throw new FsError("not-editable", t("error.onlyFiles"));
  }
  return {
    target: resolved.target,
    dir: resolved.dir,
    rel: resolved.parts.join("/"),
    stat: resolved.stat,
  };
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
    throw new FsError("not-editable", t("error.tooLarge"));
  }
  if (binaryContent(bytes)) {
    throw new FsError("not-editable", t("error.binary"));
  }
  try {
    return UTF8_DECODER.decode(bytes);
  } catch {
    throw new FsError("not-editable", t("error.utf8Only"));
  }
}

/** The first bytes of a file, for the editable flag that only needs a sample. */
function readSampleBytes(target: string, size: number): Uint8Array {
  const want = Math.min(EDIT_SAMPLE_BYTES, size);
  const buffer = new Uint8Array(want);
  let fd: number | undefined;
  try {
    fd = openSync(target, "r");
    let read = 0;
    while (read < want) {
      const got = readSync(fd, buffer, read, want - read, read);
      if (got <= 0) break;
      read += got;
    }
    return buffer.subarray(0, read);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** Whether a file's sample reads as editable text: no binary control bytes, valid UTF-8. */
export function sampleEditable(bytes: Uint8Array): "ok" | "binary" | "utf8" {
  if (bytes.length === 0) return "ok";
  if (binaryContent(bytes)) return "binary";
  // A multibyte character can be cut at the sample edge; drop up to three
  // trailing bytes before calling the sample malformed.
  for (let cut = 0; cut <= 3 && bytes.length - cut > 0; cut++) {
    try {
      UTF8_DECODER.decode(bytes.subarray(0, bytes.length - cut));
      return "ok";
    } catch {
      // try a shorter prefix
    }
  }
  return "utf8";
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
    throw new FsError("not-editable", t("error.tooLarge"));
  }
  let bytes: Buffer;
  try {
    bytes = readFileSync(resolved.target);
  } catch (error) {
    throw mapSystemError(error, t("error.readFile"));
  }
  const content = decodeEditableText(bytes);
  let stat;
  try {
    stat = lstatSync(resolved.target);
  } catch (error) {
    throw mapSystemError(error, t("error.readFile"));
  }
  if (stat.isSymbolicLink()) throw new FsError("outside-root", t("error.symlinkEdit"));
  if (!stat.isFile()) throw new FsError("not-editable", t("error.onlyFiles"));
  return { path: resolved.rel, content, baseline: baselineOf(stat) };
}

interface CachedEditability {
  mtimeMs: number;
  size: number;
  result: Editability;
}

const EDITABILITY_CACHE = new Map<string, CachedEditability>();
const EDITABILITY_CACHE_LIMIT = 512;

function cacheEditability(target: string, stat: { mtimeMs: number; size: number }, result: Editability): Editability {
  EDITABILITY_CACHE.delete(target);
  EDITABILITY_CACHE.set(target, { mtimeMs: stat.mtimeMs, size: stat.size, result });
  if (EDITABILITY_CACHE.size > EDITABILITY_CACHE_LIMIT) {
    const oldest = EDITABILITY_CACHE.keys().next().value;
    if (oldest !== undefined) EDITABILITY_CACHE.delete(oldest);
  }
  return result;
}

function editabilityAt(realRoot: string, path: unknown): Editability {
  try {
    const resolved = resolveEditableTarget(realRoot, path);
    if (resolved.stat.size > MAX_EDIT_BYTES) {
      return { editable: false, message: t("error.tooLarge") };
    }
    const cached = EDITABILITY_CACHE.get(resolved.target);
    if (cached !== undefined && cached.mtimeMs === resolved.stat.mtimeMs && cached.size === resolved.stat.size) {
      return cached.result;
    }
    let sample: Uint8Array;
    try {
      sample = readSampleBytes(resolved.target, resolved.stat.size);
    } catch (error) {
      throw mapSystemError(error, t("error.readFile"));
    }
    const verdict = sampleEditable(sample);
    if (verdict !== "ok") {
      return { editable: false, message: t(verdict === "binary" ? "error.binary" : "error.utf8Only") };
    }
    return cacheEditability(resolved.target, resolved.stat, { editable: true });
  } catch (error) {
    if (error instanceof FsError) {
      if (error.kind === "outside-root" || error.kind === "not-editable" || error.kind === "not-found") {
        return { editable: false, message: error.message };
      }
      return { editable: false, message: error.kind === "permission" ? t("error.permission") : t("error.notEditable") };
    }
    return { editable: false, message: t("error.notEditable") };
  }
}

/** Whether a file can be edited, with the sentence the page shows when it cannot. */
export function editabilityOf(root: string, path: unknown): Editability {
  try {
    return editabilityAt(realRootOf(root), path);
  } catch {
    return { editable: false, message: t("error.notEditable") };
  }
}

/**
 * Maps a served path to a slash-separated path relative to the root. Pure string
 * work on paths the caller already realpath'd; containment is re-proved by
 * editabilityAt, so this is a mapping rather than a security verdict.
 */
function relativeToServedRoot(root: string, dir: string, path: string): string | null {
  const rel = relative(root, join(dir, path)).split(sep).join("/");
  if (rel === "" || rel === ".." || rel.startsWith("../") || rel.startsWith("/")) return null;
  return rel;
}

/** The single relative-path plus editability seam shared by the daemon and the page renderer. */
export function editabilityForListing(
  root: string,
  dir: string,
  paths: string[],
): { editable: string[]; byPath: Map<string, Editability> } {
  const editable: string[] = [];
  const byPath = new Map<string, Editability>();
  let realRoot: string;
  try {
    realRoot = realRootOf(root);
  } catch {
    return { editable, byPath };
  }
  for (const path of paths) {
    if (path.endsWith("/")) continue;
    const rel = relativeToServedRoot(root, dir, path);
    if (rel === null) continue;
    const info = editabilityAt(realRoot, rel);
    byPath.set(path, info);
    if (info.editable) editable.push(path);
  }
  return { editable, byPath };
}

export function editabilityOfServedPath(root: string, dir: string, path: string): Editability {
  try {
    const realRoot = realRootOf(root);
    const rel = relativeToServedRoot(root, dir, path);
    if (rel === null) return { editable: false, message: t("error.notEditable") };
    return editabilityAt(realRoot, rel);
  } catch {
    return { editable: false, message: t("error.notEditable") };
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
      throw mapSystemError(error, t("error.saveFailed"));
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
      throw mapSystemError(error, t("error.saveFailed"));
    }
  }
  throw new FsError("io", t("error.tempCreate"));
}

/**
 * Saves edited text through a same-directory temporary file and rename, so an
 * interrupted save never truncates the original and hard links outside the
 * root keep their old inode. The original permissions are copied to the temp
 * file before it replaces the target. A stale baseline is always a save
 * conflict; the client retries with a freshly loaded baseline.
 */
export function saveForEdit(root: string, options: SaveEditOptions): SavedEdit {
  if (options === null || typeof options !== "object") {
    throw new FsError("invalid-path", t("error.saveNeedsParts"));
  }
  if (typeof options.content !== "string") {
    throw new FsError("invalid-path", t("error.contentText"));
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
    throw new FsError("invalid-path", t("error.baselineInvalid"));
  }
  const bytes = Buffer.from(options.content, "utf8");
  if (bytes.byteLength > MAX_EDIT_BYTES) {
    throw new FsError("not-editable", t("error.tooLarge"));
  }
  const realRoot = realRootOf(root);
  const resolved = resolveEditableTarget(realRoot, options.path);
  const changed = (stat: { mtimeMs: number; size: number }): boolean =>
    stat.size !== baseline.size || stat.mtimeMs !== baseline.mtimeMs;
  if (changed(resolved.stat)) {
    throw new FsError("save-conflict", t("error.saveConflict"), {
      reason: "stale-baseline",
    });
  }
  const mode = resolved.stat.mode & 0o7777;
  const temp = writeTemporaryFile(resolved.dir, bytes, mode);
  try {
    let now: Stats;
    try {
      now = lstatSync(resolved.target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
        throw new FsError("not-found", t("error.fileGone"));
      }
      throw mapSystemError(error, t("error.saveFailed"));
    }
    if (now.isSymbolicLink()) throw new FsError("outside-root", t("error.symlinkEdit"));
    if (!now.isFile()) throw new FsError("not-editable", t("error.onlyFiles"));
    if (changed(now)) {
      throw new FsError("save-conflict", t("error.saveConflict"), {
        reason: "stale-baseline",
      });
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
    if (code === "ENOENT") throw new FsError("not-found", t("error.fileGone"));
    if (code === "EACCES" || code === "EPERM") throw new FsError("permission", t("error.permission"));
    if (code === "EISDIR" || code === "ENOTDIR") {
      throw new FsError("not-editable", t("error.onlyFiles"));
    }
    throw new FsError("io", t("error.saveFailed"));
  }
  let stat: Stats;
  try {
    stat = lstatSync(resolved.target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
      throw new FsError("not-found", t("error.fileGone"));
    }
    throw mapSystemError(error, t("error.readSaved"));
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
type RelocationVerb = "rename" | "move";

const RELOCATION_FAILED = {
  rename: "error.renameFailed",
  move: "error.moveFailed",
} as const satisfies Record<RelocationVerb, "error.renameFailed" | "error.moveFailed">;

function checkRelocationDestination(
  sourceStat: Stats,
  destination: string,
  destinationRel: string,
  isDir: boolean,
  replace: boolean | undefined,
  verb: RelocationVerb,
): { existed: boolean } {
  let destinationStat: Stats;
  try {
    destinationStat = lstatSync(destination);
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") return { existed: false };
    throw mapSystemError(error, t(RELOCATION_FAILED[verb]));
  }
  const sameEntry = destinationStat.dev === sourceStat.dev && destinationStat.ino === sourceStat.ino;
  if (sameEntry) return { existed: true };
  if (replace !== true) {
    throw new FsError("conflict", t("error.existsPath", { path: destinationRel }));
  }
  if (isDir) {
    throw new FsError("conflict", t("error.existsFolder", { path: destinationRel }));
  }
  if (destinationStat.isDirectory()) {
    throw new FsError("conflict", t("error.existsOverFolder", { path: destinationRel }));
  }
  return { existed: true };
}

function mapRelocationError(error: unknown, verb: RelocationVerb, destinationRel: string): FsError {
  if (error instanceof FsError) return error;
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === "ENOENT") return new FsError("not-found", t("error.gone"));
  if (code === "EACCES" || code === "EPERM") return new FsError("permission", t("error.permission"));
  if (code === "EEXIST" || code === "ENOTEMPTY" || code === "EISDIR" || code === "ENOTDIR") {
    return new FsError("conflict", t("error.existsPath", { path: destinationRel }));
  }
  if (code === "ENAMETOOLONG" || code === "EINVAL") {
    return new FsError("invalid-path", t("error.invalidName"));
  }
  return new FsError("io", t(RELOCATION_FAILED[verb]));
}

function relocateAcrossDevices(
  source: string,
  destination: string,
  sourceStat: Stats,
  destinationExisted: boolean,
  destinationRel: string,
  hooks: RelocateHooks | undefined,
  verb: RelocationVerb,
): void {
  const copy = hooks?.copy ?? copyTree;
  const remove =
    hooks?.remove ??
    ((target: string): void => {
      rmSync(target, { recursive: true, force: false });
    });
  if (destinationExisted) {
    let temp: string | null = null;
    for (let attempt = 0; attempt < 10; attempt++) {
      const candidate = join(dirname(destination), `.openx-move-${randomBytes(6).toString("hex")}`);
      if (!pathExists(candidate)) {
        temp = candidate;
        break;
      }
    }
    if (temp === null) throw new FsError("io", t(RELOCATION_FAILED[verb]));
    try {
      copy(source, temp, sourceStat);
    } catch (error) {
      try {
        rmSync(temp, { recursive: true, force: true });
      } catch {}
      throw mapRelocationError(error, verb, destinationRel);
    }
    try {
      renameSync(temp, destination);
    } catch (error) {
      try {
        rmSync(temp, { recursive: true, force: true });
      } catch {}
      throw mapRelocationError(error, verb, destinationRel);
    }
    try {
      remove(source);
    } catch (error) {
      throw mapRelocationError(error, verb, destinationRel);
    }
    return;
  }
  try {
    copy(source, destination, sourceStat);
  } catch (error) {
    try {
      rmSync(destination, { recursive: true, force: true });
    } catch {}
    throw mapRelocationError(error, verb, destinationRel);
  }
  try {
    remove(source);
  } catch (error) {
    // Keep the destination copy: the source may already be partially removed.
    throw mapRelocationError(error, verb, destinationRel);
  }
}

function relocateEntry(
  source: string,
  destination: string,
  sourceStat: Stats,
  destinationRel: string,
  isDir: boolean,
  replace: boolean | undefined,
  hooks: RelocateHooks | undefined,
  verb: RelocationVerb,
): void {
  const { existed } = checkRelocationDestination(sourceStat, destination, destinationRel, isDir, replace, verb);
  const rename = hooks?.rename ?? ((from: string, to: string): void => void renameSync(from, to));
  try {
    rename(source, destination);
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code === "EXDEV") {
      relocateAcrossDevices(source, destination, sourceStat, existed, destinationRel, hooks, verb);
      return;
    }
    throw mapRelocationError(error, verb, destinationRel);
  }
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
    throw new FsError("invalid-path", t("error.renameNeedsParts"));
  }
  const parts = relativeParts(options.path);
  if (parts.length === 0) {
    throw new FsError("invalid-path", t("error.chooseRename"));
  }
  if (options.replace !== undefined && typeof options.replace !== "boolean") {
    throw new FsError("invalid-path", t("error.replaceBool"));
  }
  const name = validName(options.name);
  const realRoot = realRootOf(root);
  const resolved = resolveSource(realRoot, options.path);
  const isDir = resolved.stat.isDirectory();
  const destinationRel = [...resolved.parts.slice(0, -1), name].join("/");
  const result: RenamedEntry = { path: destinationRel, name, kind: isDir ? "dir" : "file" };
  if (name === resolved.name) return result;
  const destination = join(dirname(resolved.source), name);
  relocateEntry(
    resolved.source,
    destination,
    resolved.stat,
    destinationRel,
    isDir,
    options.replace,
    options.hooks,
    "rename",
  );
  return result;
}

/**
 * Moves a file or folder to another existing folder under the same served
 * root. Source and destination parents are walked without following symlinks;
 * the moved entry itself may be a symlink (only the link moves, never its
 * target). The destination folder must be a real folder, not a symlink, and a
 * folder cannot move into itself or its own subtree. Conflicts follow rename:
 * refused by default, and replace covers only a single non-folder over a
 * non-folder.
 */
export function moveEntry(root: string, options: MoveOptions): MovedEntry {
  if (options === null || typeof options !== "object") {
    throw new FsError("invalid-path", t("error.moveNeedsParts"));
  }
  const sourceParts = relativeParts(options.path);
  if (sourceParts.length === 0) {
    throw new FsError("invalid-path", t("error.chooseMove"));
  }
  const targetParts = relativeDirParts(options.to);
  if (options.replace !== undefined && typeof options.replace !== "boolean") {
    throw new FsError("invalid-path", t("error.replaceBool"));
  }
  const realRoot = realRootOf(root);
  const resolved = resolveSource(realRoot, options.path);
  const isDir = resolved.stat.isDirectory();
  if (
    isDir &&
    targetParts.length >= resolved.parts.length &&
    resolved.parts.every((part, index) => targetParts[index] === part)
  ) {
    throw new FsError("invalid-path", t("error.moveIntoSelf"));
  }
  const target = resolveParent(realRoot, targetParts.join("/"));
  const sourceRel = resolved.parts.join("/");
  const destinationRel = [...target.parts, resolved.name].join("/");
  const result: MovedEntry = { path: destinationRel, name: resolved.name, kind: isDir ? "dir" : "file" };
  if (destinationRel === sourceRel) return result;
  const destination = join(target.dir, resolved.name);
  relocateEntry(
    resolved.source,
    destination,
    resolved.stat,
    destinationRel,
    isDir,
    options.replace,
    options.hooks,
    "move",
  );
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
    throw new FsError("invalid-path", t("error.queryString"));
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
      throw mapSystemError(error, t("error.rootUnreadable"));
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

function copyTree(source: string, destination: string, sourceStat: Stats): void {
  let created = false;
  try {
    if (sourceStat.isSymbolicLink()) {
      symlinkSync(readlinkSync(source), destination);
      created = true;
      return;
    }
    if (sourceStat.isDirectory()) {
      // Create writable first so a read-only source folder can still receive
      // its children; the source mode is applied once the subtree is complete.
      mkdirSync(destination, { mode: 0o700 });
      created = true;
      for (const name of readdirSync(source)) {
        const childSource = join(source, name);
        copyTree(childSource, join(destination, name), lstatSync(childSource));
      }
      try {
        chmodSync(destination, sourceStat.mode & 0o7777);
      } catch {
        // best effort: a filesystem without chmod still has the copy
      }
      return;
    }
    if (sourceStat.isFile()) {
      copyFileSync(source, destination, constants.COPYFILE_EXCL);
      created = true;
      try {
        chmodSync(destination, sourceStat.mode & 0o7777);
      } catch {
        // best effort: a filesystem without chmod still has the copy
      }
      return;
    }
    throw new FsError("invalid-path", t("error.copyRegular"));
  } catch (error) {
    if (created) {
      try {
        rmSync(destination, { recursive: true, force: true });
      } catch {
        // the partial copy is already gone
      }
    }
    throw error;
  }
}

export function duplicateEntry(root: string, options: DuplicateOptions): DuplicatedEntry {
  if (options === null || typeof options !== "object") {
    throw new FsError("invalid-path", t("error.duplicateNeedsPath"));
  }
  const parts = relativeParts(options.path);
  if (parts.length === 0) {
    throw new FsError("invalid-path", t("error.chooseDuplicate"));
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
      throw new FsError("not-found", t("error.gone"));
    }
    throw mapSystemError(error, t("error.duplicateFailed"));
  }
  const isDir = sourceStat.isDirectory();
  const kind: CreateKind = isDir ? "dir" : "file";
  for (let attempt = 0; attempt < MAX_DEFAULT_ATTEMPTS; attempt++) {
    const candidate = duplicateCandidate(sourceName, isDir, attempt);
    const destination = join(parent.dir, candidate);
    try {
      copyTree(source, destination, sourceStat);
    } catch (error) {
      if ((error as NodeJS.ErrnoException | undefined)?.code === "EEXIST") continue;
      if (error instanceof FsError) throw error;
      throw mapSystemError(error, t("error.duplicateFailed"));
    }
    return { path: [...parent.parts, candidate].join("/"), name: candidate, kind };
  }
  throw new FsError("conflict", t("error.freeCopyName"));
}

interface ResolvedSource {
  name: string;
  source: string;
  stat: Stats;
  parts: string[];
}

function resolveSource(realRoot: string, rawPath: unknown): ResolvedSource {
  let resolved;
  try {
    resolved = resolveWriteEntry(realRoot, rawPath, { symlinkEntry: "allow" });
  } catch (error) {
    throw asFsPathError(error, {
      emptyPath: "error.chooseEntry",
      missing: "error.gone",
      system: "error.readEntry",
    });
  }
  return {
    name: resolved.name,
    source: resolved.target,
    stat: resolved.stat,
    parts: resolved.parts,
  };
}

function countContents(dir: string): { files: number; folders: number } {
  let files = 0;
  let folders = 0;
  const walk = (current: string): void => {
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch (error) {
      throw mapSystemError(error, t("error.readFolder"));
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
    throw mapSystemError(error, t("error.inspectTrash"));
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
  if (error instanceof FsError) {
    return new FsError("trash-failure", error.message, { cause: error.kind }, fsStatusForError(error));
  }
  const mapped = mapSystemError(error, fallback);
  const message = mapped.kind === "not-found" ? t("error.gone") : mapped.message;
  return new FsError("trash-failure", message, { cause: mapped.kind }, fsStatusFor(mapped.kind));
}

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
      throw mapDeleteError(error, t("error.trashMove"));
    }
  }
  const copy = hooks?.copy ?? copyTree;
  try {
    copy(source, destination, stat);
  } catch (error) {
    try {
      rmSync(destination, { recursive: true, force: true });
    } catch {
      // the partial copy stays harmless beside the intact source
    }
    throw mapDeleteError(error, t("error.trashCopy"));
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
    throw mapDeleteError(error, t("error.trashRemove"));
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
    throw new FsError("invalid-path", t("error.deleteNeedsPath"));
  }
  if (options.recursive !== undefined && typeof options.recursive !== "boolean") {
    throw new FsError("invalid-path", t("error.recursiveBool"));
  }
  const realRoot = realRootOf(root);
  const resolved = resolveSource(realRoot, options.path);
  const isDir = resolved.stat.isDirectory();
  if (isDir && options.recursive !== true) {
    const counts = countContents(resolved.source);
    if (counts.files + counts.folders > 0) {
      throw new FsError(
        "conflict",
        t("error.notEmpty", {
          name: resolved.name,
          files: t("pane.fileCount", { count: counts.files }),
          folders: t("pane.folderCount", { count: counts.folders }),
        }),
        { reason: "not-empty", ...counts },
      );
    }
  }
  const location = resolveTrashLocation(options.trash);
  try {
    mkdirSync(location.filesDir, { recursive: true, mode: 0o700 });
    if (location.infoDir !== null) mkdirSync(location.infoDir, { recursive: true, mode: 0o700 });
  } catch (error) {
    throw mapSystemError(error, t("error.prepareTrash"));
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
        throw mapSystemError(error, t("error.trashInfo"));
      }
    }
    destination = candidate;
    infoPath = candidateInfo;
    break;
  }
  if (destination === null) {
    throw new FsError("conflict", t("error.trashFreeName"));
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